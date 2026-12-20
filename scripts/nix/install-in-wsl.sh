#!/usr/bin/env bash
# One-time setup script to run INSIDE WSL 2 (Ubuntu 24.04) on the Windows laptop.
# Installs Nix (Determinate Installer), PostgreSQL 16, builds the Flake packages,
# and registers systemd services for Opentrons backend, optional mock-robot, and daily DB backup.

set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/LDM-lab-KUmed/Opentrons.git}"
SERVER_DIR="${OPENTRONS_SERVER_DIR:-/srv/opentrons}"
REPO_DIR="${SERVER_DIR}/repo"
CURRENT_USER="$(whoami)"

echo "=== Opentrons Flex WSL 2 + Nix Server Setup ==="

# 1. Ensure systemd is enabled in /etc/wsl.conf
if ! grep -q "systemd=true" /etc/wsl.conf 2>/dev/null; then
  echo "==> Enabling systemd in /etc/wsl.conf..."
  sudo tee /etc/wsl.conf >/dev/null <<'EOF'
[boot]
systemd=true
EOF
  echo "IMPORTANT: systemd was just enabled in /etc/wsl.conf."
  echo "Run 'wsl --shutdown' in Windows PowerShell, reopen Ubuntu-24.04, and run this script again."
  exit 0
fi

# 2. Set timezone to Asia/Seoul and install minimal host utilities + PostgreSQL 16
echo "==> Configuring timezone (Asia/Seoul) and installing PostgreSQL 16 + tools..."
sudo timedatectl set-timezone Asia/Seoul || true
sudo apt-get update -qq
sudo apt-get install -y -qq curl git jq postgresql-16 postgresql-client-16

# 3. Install Nix (Determinate Systems installer: enables flakes & nix-command automatically)
if ! command -v nix >/dev/null 2>&1; then
  echo "==> Installing Nix (Determinate Nix Installer)..."
  curl --proto '=https' --tlsv1.2 -sSf -L https://install.determinate.systems/nix \
    | sh -s -- install --no-confirm
  # shellcheck disable=SC1091
  source /nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh
fi

# 4. Prepare /srv/opentrons and clone repository
sudo mkdir -p "$SERVER_DIR" "$SERVER_DIR/protocols" "$SERVER_DIR/labware" "$SERVER_DIR/backups"
sudo chown -R "$CURRENT_USER:$CURRENT_USER" "$SERVER_DIR"

if [ ! -d "$REPO_DIR/.git" ]; then
  git clone "$REPO_URL" "$REPO_DIR"
else
  git -C "$REPO_DIR" pull --ff-only
fi

# 5. Create .env if missing
if [ ! -f "$SERVER_DIR/.env" ]; then
  cp "$REPO_DIR/.env.example" "$SERVER_DIR/.env"
  sed -i 's|ROBOT_URL=http://mock-robot:31950|ROBOT_URL=http://127.0.0.1:31950|' "$SERVER_DIR/.env"
  echo "BIND_ADDR=0.0.0.0:3000" >> "$SERVER_DIR/.env"
  echo "DATABASE_URL=postgres://opentrons:opentrons_change_me@127.0.0.1:5432/opentrons" >> "$SERVER_DIR/.env"
  echo "Created $SERVER_DIR/.env — edit POSTGRES_PASSWORD, ADMIN_PIN, and ROBOT_URL!"
fi

# 6. Bootstrap PostgreSQL 16 role & database
echo "==> Ensuring PostgreSQL 16 database 'opentrons' exists..."
sudo systemctl enable --now postgresql
PG_PASS=$(grep -E '^POSTGRES_PASSWORD=' "$SERVER_DIR/.env" | cut -d= -f2- | tr -d '\r' || echo "opentrons_change_me")
sudo -u postgres psql -tc "SELECT 1 FROM pg_roles WHERE rolname='opentrons'" | grep -q 1 \
  || sudo -u postgres psql -c "CREATE USER opentrons WITH PASSWORD '${PG_PASS}';"
sudo -u postgres psql -c "ALTER USER opentrons WITH PASSWORD '${PG_PASS}';"
sudo -u postgres psql -tc "SELECT 1 FROM pg_database WHERE datname='opentrons'" | grep -q 1 \
  || sudo -u postgres createdb -O opentrons opentrons

# 7. Build Nix packages and create atomic symlinks
echo "==> Building Nix packages (backend, frontend, mock-robot)..."
cd "$REPO_DIR"
nix build .#backend --out-link "$SERVER_DIR/current-backend"
nix build .#frontend --out-link "$SERVER_DIR/current-frontend"
nix build .#mock-robot --out-link "$SERVER_DIR/current-mock"
cp -f protocols/*.py "$SERVER_DIR/protocols/" 2>/dev/null || true
cp -f labware/*.json "$SERVER_DIR/labware/" 2>/dev/null || true
echo "GIT_COMMIT_HASH=$(git rev-parse --short HEAD)" > "$SERVER_DIR/release.env"

# 8. Install systemd services (backend + optional mock-robot)
echo "==> Installing systemd services..."
sudo tee /etc/systemd/system/opentrons-mock-robot.service >/dev/null <<EOF
[Unit]
Description=Mock Opentrons Flex HTTP API (:31950)
After=network.target

[Service]
Type=simple
User=${CURRENT_USER}
Environment=TZ=Asia/Seoul
ExecStart=${SERVER_DIR}/current-mock/bin/opentrons-mock-robot
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

sudo tee /etc/systemd/system/opentrons-backend.service >/dev/null <<EOF
[Unit]
Description=Opentrons Flex Central Automation Server (Nix)
After=network.target postgresql.service
Requires=postgresql.service

[Service]
Type=simple
User=${CURRENT_USER}
WorkingDirectory=${SERVER_DIR}
Environment=TZ=Asia/Seoul
Environment=STATIC_DIR=${SERVER_DIR}/current-frontend
Environment=PROTOCOLS_DIR=${SERVER_DIR}/protocols
Environment=LABWARE_DIR=${SERVER_DIR}/labware
EnvironmentFile=${SERVER_DIR}/.env
EnvironmentFile=-${SERVER_DIR}/release.env
ExecStart=${SERVER_DIR}/current-backend/bin/opentrons-backend
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

# 9. Install daily 04:00 KST pg_dump backup systemd timer
sudo tee /etc/systemd/system/opentrons-backup.service >/dev/null <<EOF
[Unit]
Description=Opentrons PostgreSQL Daily Backup

[Service]
Type=oneshot
User=${CURRENT_USER}
ExecStart=${REPO_DIR}/scripts/nix/backup-db.sh
EOF

sudo tee /etc/systemd/system/opentrons-backup.timer >/dev/null <<EOF
[Unit]
Description=Run Opentrons DB Backup daily at 04:00 KST

[Timer]
OnCalendar=*-*-* 04:00:00
Persistent=true

[Install]
WantedBy=timers.target
EOF

# 10. Allow runner user to restart opentrons-backend without interactive sudo password
echo "${CURRENT_USER} ALL=(root) NOPASSWD: /usr/bin/systemctl restart opentrons-backend" \
  | sudo tee /etc/sudoers.d/opentrons-deploy >/dev/null
sudo chmod 440 /etc/sudoers.d/opentrons-deploy

sudo systemctl daemon-reload
sudo systemctl enable --now opentrons-mock-robot opentrons-backend opentrons-backup.timer

echo ""
echo "=== Done! ==="
echo "Dashboard URL: http://localhost:3000"
echo "Check status:  systemctl status opentrons-backend opentrons-mock-robot postgresql"
echo "When connecting real Flex, edit $SERVER_DIR/.env (ROBOT_URL=http://<FLEX_IP>:31950),"
echo "then run: sudo systemctl disable --now opentrons-mock-robot && sudo systemctl restart opentrons-backend"
