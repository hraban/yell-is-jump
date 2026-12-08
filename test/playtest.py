"""Headless play-test: serves the page, feeds chromium a fake microphone from a
WAV file, and takes screenshots. Run inside `nix develop`:
    python3 test/playtest.py OUTDIR
"""
import functools, http.server, os, subprocess, sys, threading, time
from playwright.sync_api import sync_playwright


def main():
    root = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "web")
    out = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else "playtest-out")
    os.makedirs(out, exist_ok=True)

    # 2 s near-silence (calibration), then alternating loud / soft / silent hum.
    wav = os.path.join(out, "mic.wav")
    subprocess.run(["sox", "-n", "-r", "48000", "-c", "1", wav,
                    "synth", "2", "sine", "220", "vol", "0.002", ":",
                    "synth", "1.5", "sine", "220", "vol", "0.6", ":",
                    "synth", "1", "sine", "220", "vol", "0.05", ":",
                    "synth", "1", "sine", "220", "vol", "0.0", ":",
                    "synth", "2", "sine", "220", "vol", "0.3"], check=True)

    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=root)
    handler.log_message = lambda *a: None
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{srv.server_address[1]}/index.html"

    state = "({mode, score, level: +level.toFixed(2), h: Math.round(blob.h), floor: +noiseFloor.toFixed(1), micOK})"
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
        for i in range(10):
            time.sleep(0.6)
            s = pg.evaluate(state); print(f"t{i}", s)
            pg.screenshot(path=f"{out}/03-play-{i}.png")
            if s["mode"] == "bonk": break
        time.sleep(1); pg.screenshot(path=f"{out}/04-end.png"); print("end", pg.evaluate(state))
        # jump far ahead to check late-game obstacle look
        pg.evaluate("reset(); obsCount = 45; nextObsX = BX + 300; setMode('play')")
        time.sleep(2.5); pg.screenshot(path=f"{out}/05-late.png"); print("late", pg.evaluate(state))
        print("errors:", errs)
        b.close()
    return 1 if errs else 0


if __name__ == "__main__":
    sys.exit(main())
