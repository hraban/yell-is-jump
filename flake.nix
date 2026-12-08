{
  description = "Yell Is Jump: a microphone-controlled blob platformer (static single page)";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-parts.url = "github:hercules-ci/flake-parts";
    treefmt-nix = {
      url = "github:numtide/treefmt-nix";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs =
    inputs@{ self, flake-parts, ... }:
    flake-parts.lib.mkFlake { inherit inputs; } {
      imports = [ inputs.treefmt-nix.flakeModule ];

      systems = [
        "x86_64-linux"
        "aarch64-linux"
      ];

      perSystem =
        { pkgs, ... }:
        let
          python = pkgs.python3.withPackages (ps: [ ps.playwright ]);
          playwrightEnv = {
            PLAYWRIGHT_BROWSERS_PATH = "${pkgs.playwright-driver.browsers}";
            PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = "true";
          };
        in
        {
          # `nix fmt` formats the tree; `nix flake check` verifies formatting.
          treefmt = {
            projectRootFile = "flake.nix";
            programs.nixfmt = {
              enable = true;
              strict = true;
            };
            # HTML, CSS (inline) and JS under web/.
            programs.prettier.enable = true;
          };

          # Dev shell: a static file server plus a headless browser for play-testing
          # (playwright + chromium with a fake microphone fed from a WAV file).
          devShells.default = pkgs.mkShell (
            {
              packages = [
                python
                pkgs.sox # generate test audio for the fake microphone
                pkgs.static-web-server # live dev: static-web-server -p 8000 -d web -e false
              ];
            }
            // playwrightEnv
          );

          # `nix flake check` runs the headless play-test; screenshots end up in $out.
          checks.playtest =
            pkgs.runCommand "song-jump-playtest"
              (
                {
                  nativeBuildInputs = [
                    python
                    pkgs.sox
                  ];
                }
                // playwrightEnv
              )
              ''
                export HOME=$TMPDIR
                python3 ${self}/test/playtest.py $out
              '';

          # `nix run` serves the game on http://localhost:8000
          apps.default = {
            type = "app";
            program = pkgs.lib.getExe (
              pkgs.writeShellApplication {
                name = "serve";
                runtimeInputs = [ pkgs.static-web-server ];
                text = ''
                  exec static-web-server --root ${self}/web "$@"
                '';
              }
            );
          };
        };
    };
}
