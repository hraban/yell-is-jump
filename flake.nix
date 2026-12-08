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
          ];
          PLAYWRIGHT_BROWSERS_PATH = "${pkgs.playwright-driver.browsers}";
          PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = "true";
        };
      });

      # `nix run` serves the game on http://localhost:8000
      apps = forAll (pkgs: {
        default = {
          type = "app";
          program = toString (pkgs.writeShellScript "serve" ''
            cd ${self}
            echo "Yell Is Jump on http://localhost:8000"
            exec ${pkgs.python3}/bin/python3 -m http.server 8000 --bind 127.0.0.1
          '');
        };
      });
    };
}
