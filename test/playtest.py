"""Headless play-test: feeds chromium a fake microphone from a WAV file and
takes screenshots. Run inside `nix develop`:
    python3 test/playtest.py --url URL [OUTDIR]        # hit an already-running server
    python3 test/playtest.py --server BIN [OUTDIR]     # start the multiplayer server BIN, test it
                                                       # single-player and with two players
"""
import argparse, os, socket, subprocess, sys, time
from playwright.sync_api import sync_playwright

def make_wav(out):
    """Fake microphone input: 7.5 s near-silence (calibration during the 5 s
    countdown, then a bit), then loud low / soft high / silent / mid hum."""
    wav = os.path.join(out, "mic.wav")
    subprocess.run(["sox", "-n", "-r", "48000", "-c", "1", wav,
                    "synth", "7.5", "sine", "220", "vol", "0.002", ":",
                    "synth", "1.5", "sine", "110", "vol", "0.6", ":",
                    "synth", "1", "sine", "600", "vol", "0.05", ":",
                    "synth", "1", "sine", "220", "vol", "0.0", ":",
                    "synth", "2", "sine", "440", "vol", "0.3"], check=True)
    return wav


def launch(p, wav):
    return p.chromium.launch(args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
                                   f"--use-file-for-fake-audio-capture={wav}", "--autoplay-policy=no-user-gesture-required"])


def watch_errors(pg, errs):
    pg.on("pageerror", lambda e: errs.append(str(e)))
    def console(m):
        if m.type in ("error", "warning"): errs.append(m.text)
    pg.on("console", console)


def playtest_server(binary, out):
    """Start the multiplayer server on a free port, play-test it single-player,
    then with two players."""
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]
    srv = subprocess.Popen([binary, "--host", "127.0.0.1", "--port", str(port)])
    try:
        url = f"http://127.0.0.1:{port}/"
        for _ in range(50):
            try:
                socket.create_connection(("127.0.0.1", port)).close(); break
            except OSError:
                time.sleep(0.1)
        rc = playtest_url(url, os.path.join(out, "single"))
        return rc or multiplayer_test(url, os.path.join(out, "multi"))
    finally:
        srv.terminate(); srv.wait()


def multiplayer_test(url, out):
    """Two players: one starts, both count down on the same course, each sees
    the other's ghost, and they hear each other only while close."""
    out = os.path.abspath(out)
    os.makedirs(out, exist_ok=True)
    wav = make_wav(out)
    errs, fails = [], []
    def check(ok, what):
        print(("ok  " if ok else "FAIL"), what)
        if not ok: fails.append(what)
    with sync_playwright() as p:
        b = launch(p, wav)
        pages = []
        for _ in range(2):
            pg = b.new_context(viewport={"width": 1280, "height": 720}).new_page()
            watch_errors(pg, errs)
            pg.goto(url)
            pages.append(pg)
        a, c = pages
        for pg in pages:
            pg.wait_for_function("window.debug.net.online", timeout=5000)
        time.sleep(0.5)  # let state updates flow
        peers = lambda pg: pg.evaluate("window.debug.net.activePeers().map(p => p.id)")
        ids = [pg.evaluate("window.debug.net.id") for pg in pages]
        check(peers(a) == [ids[1]] and peers(c) == [ids[0]], f"players see each other: {ids}")
        a.mouse.click(640, 360)
        for pg in pages:
            pg.wait_for_function("window.debug.game.mode === 'countdown'", timeout=3000)
        seeds = [pg.evaluate("window.debug.game.levelSeed") for pg in pages]
        check(seeds[0] == seeds[1], f"same course for both: {seeds}")
        cd = [pg.evaluate("window.debug.game.modeT") for pg in pages]
        check(abs(cd[0] - cd[1]) < 0.3, f"countdowns in step: {cd}")
        c.screenshot(path=f"{out}/01-countdown.png")
        # Voice: A talks (gate forced open) while both sit at the start line.
        a.evaluate("window.debug.input.talkHold = 1e9")
        time.sleep(0.6)
        got = c.evaluate("window.debug.net.voiceRecv")
        gains = c.evaluate("window.debug.voiceGains()")
        check(got > 10, f"B receives A's voice up close: {got} frames")
        check(gains == [[ids[0], 1]], f"B hears A at full volume up close: {gains}")
        check(c.evaluate("window.debug.voice.out !== null"), "B's voice mixer is running")
        check(a.evaluate("window.debug.voice.enc?.state") == "configured", "A encodes with Opus")
        n, nb = a.evaluate("[window.debug.net.voiceSent, window.debug.net.voiceSentBytes]")
        check(n > 10 and nb / n < 150, f"A's frames are compressed: {nb / max(n, 1):.0f} B each")
        played = c.evaluate("window.debug.voice.played")
        check(played > 10, f"B decodes A's voice: {played} frames")
        for pg in pages:
            pg.wait_for_function("window.debug.game.mode === 'play'", timeout=8000)
        # Player A holds SPACE to float; player B watches A's ghost rise.
        a.keyboard.down("Space"); time.sleep(1.2)
        ghost = c.evaluate("window.debug.net.activePeers()[0]")
        check(ghost["mode"] == "play" and ghost["h"] > 50, f"B sees A's ghost floating: mode {ghost['mode']} h {ghost['h']:.0f}")
        check(c.evaluate("window.debug.net.othersBusy()"), "B knows a run is under way")
        check(a.evaluate("window.debug.input.usedKb"), "A is flagged as a keyboard player")
        check(ghost.get("kb") is True, "B sees A's keyboard flag")
        check(c.evaluate("!window.debug.input.usedKb"), "B (mic only) isn't flagged")
        c.screenshot(path=f"{out}/02-ghost.png")
        a.keyboard.up("Space")
        # Follow mode: A runs on (its course cleared, so it can't bonk), B
        # bonks, then follows A from its bonk screen.
        a.evaluate("(({game: g}) => { g.obstacles = []; g.nextObsX = 1e12 })(window.debug)")
        c.evaluate("window.debug.game.setMode('bonk')")
        c.wait_for_selector("#follow:visible", timeout=2000)
        c.screenshot(path=f"{out}/03-bonk-follow-button.png")
        c.click("#follow"); time.sleep(1.5)
        v = c.evaluate("window.debug.view()")
        lead = c.evaluate("window.debug.net.activePeers()[0].x")
        check(v["following"] and v["watched"] == ids[0], f"B follows A: {v}")
        check(abs(v["viewX"] + 230 - lead) < 40, f"B's view is on A: view {v['viewX']:.0f}, A at {lead:.0f}")
        c.screenshot(path=f"{out}/04-following.png")
        c.click("#follow"); time.sleep(1)
        v = c.evaluate("window.debug.view()")
        own = c.evaluate("window.debug.game.camX")
        check(not v["following"] and abs(v["viewX"] - own) < 1, f"B back on its own blob: {v}")
        # A is running away from bonked B: once out of earshot the server stops
        # passing A's voice on (A sends below the full 50/s here: with B in
        # front, A's frames get throttled), and B's mixer has A at zero.
        dist = "Math.abs(window.debug.net.activePeers()[0].x - window.debug.game.blobCenter().x - window.debug.game.camX)"
        c.wait_for_function(f"{dist} > 400", timeout=10000)
        time.sleep(0.2)  # frames already on their way
        got, sent = c.evaluate("window.debug.net.voiceRecv"), a.evaluate("window.debug.net.voiceSent")
        time.sleep(1)
        got2, sent2 = c.evaluate("window.debug.net.voiceRecv"), a.evaluate("window.debug.net.voiceSent")
        check(sent2 - sent > 5 and got2 == got, f"B stops receiving A from afar: A sent {sent2 - sent}, B got {got2 - got}")
        check(c.evaluate("window.debug.voiceGains()") == [], "B hears nobody from afar")
        # Follow mode moves B's ears to A: B hears A again, at full volume.
        c.click("#follow"); time.sleep(0.5)
        got = c.evaluate("window.debug.net.voiceRecv"); time.sleep(1)
        got2 = c.evaluate("window.debug.net.voiceRecv")
        check(got2 - got > 5, f"B receives A's voice while following from afar: {got2 - got} frames")
        gains = c.evaluate("window.debug.voiceGains()")
        check(gains == [[ids[0], 1]], f"B hears A at full volume while following: {gains}")
        # A's run ends: its keyboard flag is cleared, for B too.
        a.evaluate("window.debug.game.setMode('bonk')"); time.sleep(0.5)
        check(not a.evaluate("window.debug.input.usedKb"), "A's keyboard flag clears when its run ends")
        check(c.evaluate("window.debug.net.activePeers()[0].kb") is False, "B sees A's keyboard flag cleared")
        print("errors:", errs)
        b.close()
    return 1 if errs or fails else 0


def playtest_url(url, out):
    """Play-test the game at `url` (a game server that is already running).
    Screenshots and the generated mic WAV go to `out`. Returns 0 on success."""
    out = os.path.abspath(out)
    os.makedirs(out, exist_ok=True)

    wav = make_wav(out)

    # client.js exposes window.debug = {game, input, speed}
    state = ("(({game: g, input: i, speed}) => ({mode: g.mode, score: g.score, level: +i.level.toFixed(2),"
             " h: Math.round(g.blob.h), hz: Math.round(i.pitchHz), pitch: +i.pitch.toFixed(2),"
             " v: Math.round(speed(i.pitch)), floor: +i.noiseFloor.toFixed(1), micOK: i.micOK}))(window.debug)")
    with sync_playwright() as p:
        b = launch(p, wav)
        pg = b.new_page(viewport={"width": 1280, "height": 720})
        errs = []
        watch_errors(pg, errs)
        pg.goto(url)
        pg.wait_for_function("window.debug.net.online", timeout=5000)
        time.sleep(0.8)
        pg.screenshot(path=f"{out}/01-title.png")
        pg.mouse.click(640, 360); time.sleep(0.7)
        pg.screenshot(path=f"{out}/02-calib.png"); print("calib", pg.evaluate(state))
        time.sleep(2); pg.screenshot(path=f"{out}/02b-countdown.png"); print("countdown", pg.evaluate(state))
        pg.wait_for_function("window.debug.game.mode !== 'countdown'", timeout=10000)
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
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--url", help="URL of a game server that is already running")
    src.add_argument("--server", help="multiplayer server binary to start and test (single- and two-player)")
    ap.add_argument("out", nargs="?", default="playtest-out", help="output directory (default: playtest-out)")
    args = ap.parse_args()
    if args.url:
        return playtest_url(args.url, args.out)
    return playtest_server(args.server, args.out)


if __name__ == "__main__":
    sys.exit(main())
