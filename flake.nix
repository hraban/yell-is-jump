{
  description = "Yell Is Jump: a microphone-controlled multiplayer blob platformer";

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
        { config, pkgs, ... }:
        let
          python = pkgs.python3.withPackages (ps: [ ps.playwright ]);
          playwrightEnv = {
            PLAYWRIGHT_BROWSERS_PATH = "${pkgs.playwright-driver.browsers}";
            PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = "true";
          };
          # Multiplayer relay + static file server, with web/ embedded.
          server = pkgs.buildGoModule {
            pname = "song-jump";
            version = "0.1.0";
            src = pkgs.lib.fileset.toSource {
              root = ./.;
              fileset = pkgs.lib.fileset.unions [
                ./go.mod
                ./go.sum
                ./server
                ./web
              ];
            };
            subPackages = [ "server" ];
            postInstall = "mv $out/bin/server $out/bin/song-jump";
            vendorHash = "sha256-CBw6J1e0lhj0fPPJt/ORRHQ14ENhgJRXhJxwzhm+zZQ=";
            meta.mainProgram = "song-jump";
          };
        in
        {
          packages.default = server;

          # `nix fmt` formats the tree; `nix flake check` verifies formatting.
          treefmt = {
            projectRootFile = "flake.nix";
            programs.nixfmt = {
              enable = true;
              strict = true;
            };
            # HTML, CSS and JS under web/.
            programs.prettier.enable = true;
            programs.gofmt.enable = true;
          };

          # Dev shell: Go for the server, plus a headless browser for play-testing
          # (playwright + chromium with a fake microphone fed from a WAV file).
          # Live dev: go run ./server --web web
          devShells.default = pkgs.mkShell (
            {
              packages = [
                pkgs.go
                python
                pkgs.sox # generate test audio for the fake microphone
                config.treefmt.build.wrapper # `treefmt`: same formatters as `nix fmt`
              ];
            }
            // playwrightEnv
          );

          # `nix flake check` runs the headless play-test against the server, one
          # player and two; screenshots end up in $out.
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
                python3 ${self}/test/playtest.py --server ${pkgs.lib.getExe server} $out
              '';

          # `nix run` serves the game on http://127.0.0.1:8000 (--host, --port).
          apps.default = {
            type = "app";
            program = pkgs.lib.getExe server;
          };
        };
    };
}
