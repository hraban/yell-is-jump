{
  description = "Yell Is Jump: a microphone-controlled blob platformer (static single page)";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { self, nixpkgs }:
    let
      systems = [ "x86_64-linux" "aarch64-linux" ];
      forAll = f: nixpkgs.lib.genAttrs systems (s: f nixpkgs.legacyPackages.${s});
    in {
      # Dev shell: a static file server plus a headless browser for play-testing
      # (playwright + chromium with a fake microphone fed from a WAV file).
      devShells = forAll (pkgs: {
        default = pkgs.mkShell {
          packages = [
            (pkgs.python3.withPackages (ps: [ ps.playwright ]))
            pkgs.sox # generate test audio for the fake microphone
            pkgs.static-web-server # live dev: static-web-server -p 8000 -d web -e false
          ];
          PLAYWRIGHT_BROWSERS_PATH = "${pkgs.playwright-driver.browsers}";
          PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = "true";
        };
      });

      # `nix flake check` runs the headless play-test; screenshots end up in $out.
      checks = forAll (pkgs: {
        playtest = pkgs.runCommand "song-jump-playtest" {
          nativeBuildInputs = [
            (pkgs.python3.withPackages (ps: [ ps.playwright ]))
            pkgs.sox
          ];
          PLAYWRIGHT_BROWSERS_PATH = "${pkgs.playwright-driver.browsers}";
          PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = "true";
        } ''
          export HOME=$TMPDIR
          python3 ${self}/test/playtest.py $out
        '';
      });

      # `nix run` serves the game on http://localhost:8000
      apps = forAll (pkgs: {
        default = {
          type = "app";
          program = pkgs.lib.getExe (pkgs.writeShellApplication {
            name = "serve";
            runtimeInputs = [ pkgs.static-web-server ];
            text = ''
              echo "Yell Is Jump on http://localhost:8000"
              exec static-web-server \
                --host 127.0.0.1 --port 8000 --root ${self}/web
            '';
          });
        };
      });
    };
}
