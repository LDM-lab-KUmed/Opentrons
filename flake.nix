{
  description = "Opentrons Flex Central Automation Server (Nix Flake — Rust Axum + React + PostgreSQL 16 + Mock Robot)";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  };

  outputs = { self, nixpkgs }:
    let
      supportedSystems = [ "x86_64-linux" "aarch64-linux" "aarch64-darwin" "x86_64-darwin" ];
      forAllSystems = f: nixpkgs.lib.genAttrs supportedSystems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      packages = forAllSystems (pkgs:
        let
          backend = pkgs.rustPlatform.buildRustPackage {
            pname = "opentrons-backend";
            version = "0.1.0";
            src = ./backend;
            cargoLock.lockFile = ./backend/Cargo.lock;
            nativeBuildInputs = [ pkgs.pkg-config ];
            meta.mainProgram = "opentrons-backend";
          };

          frontend = pkgs.buildNpmPackage {
            pname = "opentrons-frontend";
            version = "0.1.0";
            src = ./frontend;
            npmDeps = pkgs.importNpmLock {
              npmRoot = ./frontend;
            };
            npmConfigHook = pkgs.importNpmLock.npmConfigHook;
            installPhase = ''
              runHook preInstall
              mkdir -p $out
              cp -r dist/* $out/
              runHook postInstall
            '';
          };

          mockPython = pkgs.python312.withPackages (ps: [
            ps.fastapi
            ps.uvicorn
            ps.python-multipart
            ps.pydantic
          ]);

          mock-robot = pkgs.writeShellApplication {
            name = "opentrons-mock-robot";
            runtimeInputs = [ mockPython ];
            text = ''
              export TZ="''${TZ:-Asia/Seoul}"
              exec uvicorn main:app \
                --app-dir ${./mock-robot} \
                --host "''${MOCK_HOST:-127.0.0.1}" \
                --port "''${MOCK_PORT:-31950}"
            '';
          };

          opentrons-stack = pkgs.writeShellApplication {
            name = "opentrons-server-up";
            runtimeInputs = [
              pkgs.postgresql_16
              pkgs.coreutils
              backend
              mock-robot
            ];
            text = ''
              set -euo pipefail
              export TZ="''${TZ:-Asia/Seoul}"
              export PGTZ="''${TZ}"

              if [ -f ".env" ]; then
                set -a
                # shellcheck disable=SC1091
                source .env
                set +a
              fi

              DATA_DIR="''${OPENTRONS_DATA_DIR:-$HOME/.local/share/opentrons}"
              PGDATA="''${PGDATA:-$DATA_DIR/pgdata}"
              PGPORT="''${PGPORT:-5432}"
              PGUSER="''${POSTGRES_USER:-opentrons}"
              PGPASS="''${POSTGRES_PASSWORD:-opentrons}"
              PGDB="''${POSTGRES_DB:-opentrons}"
              mkdir -p "$DATA_DIR"

              if [ ! -f "$PGDATA/PG_VERSION" ]; then
                echo "[opentrons-nix] Initializing PostgreSQL 16 at $PGDATA..."
                initdb -D "$PGDATA" --encoding=UTF8 --locale=C --username="$PGUSER" >/dev/null
                echo "listen_addresses = '127.0.0.1'" >> "$PGDATA/postgresql.conf"
                echo "port = $PGPORT" >> "$PGDATA/postgresql.conf"
                echo "timezone = 'Asia/Seoul'" >> "$PGDATA/postgresql.conf"
              fi

              pg_ctl -D "$PGDATA" -l "$DATA_DIR/postgres.log" -o "-k $DATA_DIR" start >/dev/null || true

              until pg_isready -h 127.0.0.1 -p "$PGPORT" -U "$PGUSER" >/dev/null 2>&1; do
                sleep 0.5
              done

              psql -h 127.0.0.1 -p "$PGPORT" -U "$PGUSER" -d postgres -tc \
                "SELECT 1 FROM pg_database WHERE datname = '$PGDB'" | grep -q 1 \
                || createdb -h 127.0.0.1 -p "$PGPORT" -U "$PGUSER" "$PGDB"

              psql -h 127.0.0.1 -p "$PGPORT" -U "$PGUSER" -d postgres \
                -c "ALTER USER \"$PGUSER\" WITH PASSWORD '$PGPASS';" >/dev/null

              MOCK_PID=""
              cleanup() {
                if [ -n "$MOCK_PID" ]; then
                  kill "$MOCK_PID" 2>/dev/null || true
                fi
                pg_ctl -D "$PGDATA" stop -m fast >/dev/null 2>&1 || true
              }
              trap cleanup EXIT INT TERM

              export ROBOT_URL="''${ROBOT_URL:-http://127.0.0.1:31950}"
              if [[ "$ROBOT_URL" == *"127.0.0.1"* || "$ROBOT_URL" == *"localhost"* ]]; then
                echo "[opentrons-nix] Starting mock-robot on :31950..."
                opentrons-mock-robot &
                MOCK_PID=$!
              fi

              export DATABASE_URL="postgres://$PGUSER:$PGPASS@127.0.0.1:$PGPORT/$PGDB"
              export BIND_ADDR="''${BIND_ADDR:-0.0.0.0:3000}"
              export STATIC_DIR="${frontend}"
              export PROTOCOLS_DIR="''${PROTOCOLS_DIR:-$(pwd)/protocols}"
              export LABWARE_DIR="''${LABWARE_DIR:-$(pwd)/labware}"
              export GIT_COMMIT_HASH="''${GIT_COMMIT_HASH:-${self.shortRev or "dirty"}}"

              echo "[opentrons-nix] Starting Opentrons Central Server at http://localhost:3000 (ROBOT_URL=$ROBOT_URL)"
              exec opentrons-backend
            '';
          };
        in
        {
          inherit backend frontend mock-robot opentrons-stack;
          default = opentrons-stack;
        }
      );

      apps = forAllSystems (pkgs: {
        default = {
          type = "app";
          program = "${self.packages.${pkgs.system}.opentrons-stack}/bin/opentrons-server-up";
        };
        backend = {
          type = "app";
          program = "${self.packages.${pkgs.system}.backend}/bin/opentrons-backend";
        };
        mock-robot = {
          type = "app";
          program = "${self.packages.${pkgs.system}.mock-robot}/bin/opentrons-mock-robot";
        };
      });

      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShell {
          packages = with pkgs; [
            rustc
            cargo
            rustfmt
            clippy
            pkg-config
            nodejs_22
            postgresql_16
            python312
            curl
            jq
            git
          ];
          shellHook = ''
            export TZ="Asia/Seoul"
            echo "Opentrons Flex Nix DevShell ready (Rust $(rustc --version | cut -d' ' -f2), Node $(node --version), PG 16)"
          '';
        };
      });

      # Declarative NixOS / NixOS-WSL systemd service module
      nixosModules.default = { config, lib, pkgs, ... }:
        let
          cfg = config.services.opentrons-server;
          pkgSet = self.packages.${pkgs.system};
        in
        {
          options.services.opentrons-server = {
            enable = lib.mkEnableOption "Opentrons Flex Central Automation Server";
            port = lib.mkOption {
              type = lib.types.port;
              default = 3000;
              description = "HTTP port for dashboard + REST API + SSE.";
            };
            environmentFile = lib.mkOption {
              type = lib.types.nullOr lib.types.path;
              default = null;
              description = "Path to .env file containing ADMIN_PIN, ROBOT_URL, WEBHOOK_URL, etc.";
            };
            repoDir = lib.mkOption {
              type = lib.types.str;
              default = "/srv/opentrons-automation";
              description = "Working checkout directory holding protocols/ and labware/.";
            };
            enableMockRobot = lib.mkOption {
              type = lib.types.bool;
              default = false;
              description = "Enable local mock-robot (:31950) systemd service for testing without Flex.";
            };
          };

          config = lib.mkIf cfg.enable {
            time.timeZone = lib.mkDefault "Asia/Seoul";

            services.postgresql = {
              enable = true;
              package = pkgs.postgresql_16;
              ensureDatabases = [ "opentrons" ];
              ensureUsers = [
                {
                  name = "opentrons";
                  ensureDBOwnership = true;
                }
              ];
            };

            systemd.services.opentrons-mock-robot = lib.mkIf cfg.enableMockRobot {
              description = "Mock Opentrons Flex HTTP API (:31950)";
              wantedBy = [ "multi-user.target" ];
              serviceConfig = {
                ExecStart = "${pkgSet.mock-robot}/bin/opentrons-mock-robot";
                Restart = "always";
                RestartSec = 3;
              };
            };

            systemd.services.opentrons-backend = {
              description = "Opentrons Flex Central Automation Server (Rust + React SPA)";
              after = [ "network.target" "postgresql.service" ];
              requires = [ "postgresql.service" ];
              wantedBy = [ "multi-user.target" ];
              environment = {
                TZ = "Asia/Seoul";
                BIND_ADDR = "0.0.0.0:${toString cfg.port}";
                DATABASE_URL = "postgres://opentrons@127.0.0.1:5432/opentrons";
                STATIC_DIR = "${pkgSet.frontend}";
                PROTOCOLS_DIR = "${cfg.repoDir}/protocols";
                LABWARE_DIR = "${cfg.repoDir}/labware";
                GIT_COMMIT_HASH = self.shortRev or "nix-release";
              };
              serviceConfig = {
                ExecStart = "${pkgSet.backend}/bin/opentrons-backend";
                EnvironmentFile = lib.mkIf (cfg.environmentFile != null) cfg.environmentFile;
                Restart = "always";
                RestartSec = 3;
                DynamicUser = false;
                User = "opentrons";
              };
            };

            users.users.opentrons = {
              isSystemUser = true;
              group = "opentrons";
            };
            users.groups.opentrons = {};

            networking.firewall.allowedTCPPorts = [ cfg.port ];
          };
        };
    };
}
