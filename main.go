// Yell Is Jump multiplayer server: serves the static game assets and relays
// game messages between all connected players over a websocket at /ws.
//
// The server is a dumb relay with two exceptions: it stamps every relayed
// message with the sender's id, and it picks the level seed for a "start" when
// the requester didn't pin one. It assumes plain HTTP behind a TLS-terminating
// proxy; the client picks ws:// or wss:// from the page's own scheme.
//
// Protocol (JSON text frames):
//
//	server -> client  {"type":"welcome","id":N}
//	client -> server  {"type":"state",...}           relayed to everyone else, with "id"
//	client -> server  {"type":"start","seed":S?}     relayed to everyone incl. sender, with "id" and "seed"
//	server -> client  {"type":"leave","id":N}        a player disconnected
package main

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"flag"
	"io/fs"
	"log"
	"math/rand/v2"
	"net"
	"net/http"
	"os"
	"strconv"
	"sync"
	"time"

	"github.com/coder/websocket"
)

//go:embed web
var embedded embed.FS

const (
	maxMessage = 4096             // bytes; game messages are ~200
	sendQueue  = 256              // per-client outgoing buffer; overflowing it drops the client
	writeWait  = 5 * time.Second  // per-frame write deadline
	pingEvery  = 25 * time.Second // keeps idle proxies from cutting the connection
)

type client struct {
	id   int
	send chan []byte
}

type hub struct {
	mu      sync.Mutex
	nextID  int
	clients map[int]*client
}

func (h *hub) join() *client {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.nextID++
	c := &client{id: h.nextID, send: make(chan []byte, sendQueue)}
	h.clients[c.id] = c
	return c
}

func (h *hub) leave(c *client) {
	h.mu.Lock()
	_, ok := h.clients[c.id]
	delete(h.clients, c.id)
	h.mu.Unlock()
	if ok {
		close(c.send)
		h.broadcast(mustJSON(map[string]any{"type": "leave", "id": c.id}), 0)
	}
}

// broadcast queues msg for every client except `except` (0: nobody excepted).
// A client whose queue is full is too slow to keep up and gets dropped.
func (h *hub) broadcast(msg []byte, except int) {
	var slow []*client
	h.mu.Lock()
	for id, c := range h.clients {
		if id == except {
			continue
		}
		select {
		case c.send <- msg:
		default:
			slow = append(slow, c)
		}
	}
	h.mu.Unlock()
	for _, c := range slow {
		log.Printf("player %d: send queue full, dropping", c.id)
		h.leave(c)
	}
}

func mustJSON(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return b
}

// handle processes one incoming message from c.
func (h *hub) handle(c *client, data []byte) {
	var msg map[string]json.RawMessage
	if err := json.Unmarshal(data, &msg); err != nil {
		return
	}
	var typ string
	_ = json.Unmarshal(msg["type"], &typ)
	msg["id"] = mustJSON(c.id)
	switch typ {
	case "state":
		h.broadcast(mustJSON(msg), c.id)
	case "start":
		var seed *int32
		_ = json.Unmarshal(msg["seed"], &seed)
		if seed == nil {
			s := rand.Int32()
			seed = &s
		}
		msg["seed"] = mustJSON(*seed)
		log.Printf("player %d starts a run, seed %d", c.id, *seed)
		h.broadcast(mustJSON(msg), 0)
	}
}

func (h *hub) serveWS(w http.ResponseWriter, r *http.Request) {
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		// No auth and no cookies, so there is nothing for an origin check to
		// protect; and a proxy in front may rewrite Host, which would make the
		// default same-origin check reject legitimate players.
		InsecureSkipVerify: true,
	})
	if err != nil {
		return
	}
	conn.SetReadLimit(maxMessage)
	c := h.join()
	log.Printf("player %d joined from %s", c.id, clientAddr(r))
	ctx, cancel := context.WithCancel(r.Context())
	defer func() {
		cancel()
		h.leave(c)
		conn.CloseNow()
		log.Printf("player %d left", c.id)
	}()

	go writer(ctx, cancel, conn, c)
	c.send <- mustJSON(map[string]any{"type": "welcome", "id": c.id})

	for {
		typ, data, err := conn.Read(ctx)
		if err != nil {
			return
		}
		if typ == websocket.MessageText {
			h.handle(c, data)
		}
	}
}

func writer(ctx context.Context, cancel context.CancelFunc, conn *websocket.Conn, c *client) {
	defer cancel()
	ping := time.NewTicker(pingEvery)
	defer ping.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case msg, ok := <-c.send:
			if !ok {
				return
			}
			wctx, wcancel := context.WithTimeout(ctx, writeWait)
			err := conn.Write(wctx, websocket.MessageText, msg)
			wcancel()
			if err != nil {
				return
			}
		case <-ping.C:
			pctx, pcancel := context.WithTimeout(ctx, writeWait)
			err := conn.Ping(pctx)
			pcancel()
			if err != nil {
				return
			}
		}
	}
}

// clientAddr is the player's address, trusting the proxy's X-Forwarded-For.
func clientAddr(r *http.Request) string {
	if f := r.Header.Get("X-Forwarded-For"); f != "" {
		return f
	}
	return r.RemoteAddr
}

func main() {
	host := flag.String("host", "127.0.0.1", "address to bind to")
	port := flag.Int("port", 8000, "port to listen on")
	webDir := flag.String("web", "", "serve static assets from this directory instead of the built-in copy (for live editing)")
	flag.Parse()

	var assets fs.FS
	if *webDir != "" {
		assets = os.DirFS(*webDir)
	} else {
		sub, err := fs.Sub(embedded, "web")
		if err != nil {
			log.Fatal(err)
		}
		assets = sub
	}

	h := &hub{clients: map[int]*client{}}
	mux := http.NewServeMux()
	mux.HandleFunc("/ws", h.serveWS)
	mux.Handle("/", http.FileServerFS(assets))

	addr := net.JoinHostPort(*host, strconv.Itoa(*port))
	log.Printf("Yell Is Jump on http://%s/", addr)
	srv := &http.Server{Addr: addr, Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}
