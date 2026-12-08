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
//	                                                 (x, h and follow also steer voice, below)
//	client -> server  {"type":"start","seed":S?}     relayed to everyone incl. sender, with "id" and "seed"
//	server -> client  {"type":"leave","id":N}        a player disconnected
//
// Voice (binary frames):
//
//	client -> server  <codec: 1 byte><payload>        one 20 ms frame of mic audio, 16 kHz mono
//	server -> client  <id: uint32 BE><codec><payload> the same, from player id
//
// The codec is 0 for μ-law (320 bytes) or 1 for an Opus packet; the server
// doesn't look inside, the clients sort it out (see web/voice.js).
//
// Voice is the third exception: it only goes to players within earshot. The
// server keeps each player's last reported blob position (x, h of "state")
// and skips anyone further than hearRange from the speaker. Clients do the
// actual distance fade (inverse square, silent at about a quarter screen);
// hearRange is that cutoff plus slack for positions that are a frame or two
// old.
//
// A player in follow mode (bonked, watching someone else run) says whom in
// the "follow" field of its state (a player id, 0 for nobody). Its ears then
// move to that player: it gets what anyone within hearRange of the followed
// player says, and everything the followed player says, at any distance.
package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"flag"
	"io/fs"
	"log"
	"math"
	"math/rand/v2"
	"net"
	"net/http"
	"os"
	"strconv"
	"sync"
	"time"

	"github.com/coder/websocket"

	"song-jump/web"
)

const (
	maxMessage = 4096             // bytes; game messages are ~200
	sendQueue  = 256              // per-client outgoing buffer; overflowing it drops the client
	writeWait  = 5 * time.Second  // per-frame write deadline
	pingEvery  = 25 * time.Second // keeps idle proxies from cutting the connection
	hearRange  = 320              // px; see the voice notes at the top (the clients' cutoff is 240)
)

// frame is one outgoing websocket message.
type frame struct {
	binary bool
	data   []byte
}

type client struct {
	id   int
	send chan frame
	// Last reported blob position (world px), guarded by the hub's mu.
	x, h   float64
	hasPos bool
	follow int // id of the player this one is watching in follow mode, or 0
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
	c := &client{id: h.nextID, send: make(chan frame, sendQueue)}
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
		case c.send <- frame{data: msg}:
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

// relayVoice passes a frame of c's voice to every other player within
// hearRange of c. Voice is expendable: a client whose queue is half full just
// misses the frame, keeping room for game messages, rather than being dropped.
func (h *hub) relayVoice(c *client, audio []byte) {
	msg := make([]byte, 4+len(audio))
	binary.BigEndian.PutUint32(msg, uint32(c.id))
	copy(msg[4:], audio)
	h.mu.Lock()
	defer h.mu.Unlock()
	if !c.hasPos {
		return
	}
	for id, o := range h.clients {
		if id == c.id || !h.hears(o, c) {
			continue
		}
		if len(o.send) > sendQueue/2 {
			continue
		}
		select {
		case o.send <- frame{binary: true, data: msg}:
		default:
		}
	}
}

// hears reports whether listener o should get speaker c's voice: o follows
// c, or o's ears (its own blob, or the blob of whoever it follows) are within
// hearRange of c. Called with mu held.
func (h *hub) hears(o, c *client) bool {
	if o.follow == c.id {
		return true
	}
	ears := o
	if f, ok := h.clients[o.follow]; ok && f.hasPos {
		ears = f
	}
	return ears.hasPos && math.Hypot(ears.x-c.x, ears.h-c.h) <= hearRange
}

// setPos records c's blob position, and whom it follows, from a "state"
// message.
func (h *hub) setPos(c *client, msg map[string]json.RawMessage) {
	var x, y *float64
	var follow int
	_ = json.Unmarshal(msg["x"], &x)
	_ = json.Unmarshal(msg["h"], &y)
	_ = json.Unmarshal(msg["follow"], &follow)
	h.mu.Lock()
	defer h.mu.Unlock()
	c.follow = follow
	if x != nil && y != nil {
		c.x, c.h, c.hasPos = *x, *y, true
	}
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
		h.setPos(c, msg)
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
	c.send <- frame{data: mustJSON(map[string]any{"type": "welcome", "id": c.id})}

	for {
		typ, data, err := conn.Read(ctx)
		if err != nil {
			return
		}
		switch typ {
		case websocket.MessageText:
			h.handle(c, data)
		case websocket.MessageBinary:
			h.relayVoice(c, data)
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
			typ := websocket.MessageText
			if msg.binary {
				typ = websocket.MessageBinary
			}
			wctx, wcancel := context.WithTimeout(ctx, writeWait)
			err := conn.Write(wctx, typ, msg.data)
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

	var assets fs.FS = web.FS
	if *webDir != "" {
		assets = os.DirFS(*webDir)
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
