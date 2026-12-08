"""Headless play-test: feeds chromium a fake microphone from a WAV file and
takes screenshots. Run inside `nix develop`:
    python3 test/playtest.py [OUTDIR]                  # serve ./web ourselves
    python3 test/playtest.py --dir DIR [OUTDIR]        # serve static assets from DIR
    python3 test/playtest.py --url URL [OUTDIR]        # hit an already-running server
"""
import argparse, functools, http.server, os, subprocess, sys, threading, time
from playwright.sync_api import sync_playwright

DEFAULT_ROOT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "web")


def playtest_dir(root, out):
    """Serve the static assets in `root` on a throwaway local port and play-test them."""
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=os.path.abspath(root))
    handler.log_message = lambda *a: None
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        return playtest_url(f"http://127.0.0.1:{srv.server_address[1]}/index.html", out)
    finally:
        srv.shutdown()
        srv.server_close()


def playtest_url(url, out):
    """Play-test the game at `url` (a web server that is already hosting it).
    Screenshots and the generated mic WAV go to `out`. Returns 0 on success."""
    out = os.path.abspath(out)
    os.makedirs(out, exist_ok=True)

    # 7.5 s near-silence (calibration + 5 s countdown), then loud low / soft high / silent / mid hum.
    wav = os.path.join(out, "mic.wav")
    subprocess.run(["sox", "-n", "-r", "48000", "-c", "1", wav,
                    "synth", "7.5", "sine", "220", "vol", "0.002", ":",
                    "synth", "1.5", "sine", "110", "vol", "0.6", ":",
                    "synth", "1", "sine", "600", "vol", "0.05", ":",
                    "synth", "1", "sine", "220", "vol", "0.0", ":",
                    "synth", "2", "sine", "440", "vol", "0.3"], check=True)

    # client.js exposes window.debug = {game, input, speed}
    state = ("(({game: g, input: i, speed}) => ({mode: g.mode, score: g.score, level: +i.level.toFixed(2),"
             " h: Math.round(g.blob.h), hz: Math.round(i.pitchHz), pitch: +i.pitch.toFixed(2),"
             " v: Math.round(speed(i.pitch)), floor: +i.noiseFloor.toFixed(1), micOK: i.micOK}))(window.debug)")
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
                                    f"--use-file-for-fake-audio-capture={wav}", "--autoplay-policy=no-user-gesture-required"])
        pg = b.new_page(viewport={"width": 1280, "height": 720})
        errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.on("console", lambda m: m.type in ("error", "warning") and errs.append(m.text))
        pg.goto(url); time.sleep(0.8)
        pg.screenshot(path=f"{out}/01-title.png")
        pg.mouse.click(640, 360); time.sleep(0.7)
        pg.screenshot(path=f"{out}/02-calib.png"); print("calib", pg.evaluate(state))
        time.sleep(2); pg.screenshot(path=f"{out}/02b-countdown.png"); print("countdown", pg.evaluate(state))
        pg.wait_for_function("window.debug.game.mode !== 'calib' && window.debug.game.mode !== 'countdown'", timeout=10000)
        for i in range(10):
            time.sleep(0.6)
            s = pg.evaluate(state); print(f"t{i}", s)
            pg.screenshot(path=f"{out}/03-play-{i}.png")
            if s["mode"] == "bonk": break
        time.sleep(1); pg.screenshot(path=f"{out}/04-end.png"); print("end", pg.evaluate(state))
        # jump far ahead to check late-game obstacle look
        pg.evaluate("(({game: g}) => { g.reset(); g.obsCount = 45; g.nextObsX = g.blobCenter().x + 300; g.setMode('play') })(window.debug)")
        time.sleep(2.5); pg.screenshot(path=f"{out}/05-late.png"); print("late", pg.evaluate(state))
        print("errors:", errs)
        b.close()
    return 1 if errs else 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    src = ap.add_mutually_exclusive_group()
    src.add_argument("--dir", default=DEFAULT_ROOT, help="directory of static assets to serve (default: ./web)")
    src.add_argument("--url", help="URL of a web server already hosting the game")
    ap.add_argument("out", nargs="?", default="playtest-out", help="output directory (default: playtest-out)")
    args = ap.parse_args()
    if args.url:
        return playtest_url(args.url, args.out)
    return playtest_dir(args.dir, args.out)


if __name__ == "__main__":
    sys.exit(main())
