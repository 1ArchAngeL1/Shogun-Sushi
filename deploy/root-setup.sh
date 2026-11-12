#!/usr/bin/env bash
#
# One-time server setup. Needs root; everything afterwards (deploys, restarts,
# password changes) is done by the deploy user without sudo.
#
#     sudo bash /home/urbancare/deploy/shogun-sushi/current/deploy/root-setup.sh
#     sudo bash .../root-setup.sh --http2      # also turn on HTTP/2 in nginx
#
# What it does, in order:
#   1. Copies anything changed in the old checkout's data/ since the new release
#      was prepared (a menu edit, a new upload) into the shared data directory.
#   2. Gives the service user (www-data) ownership of that directory, with the
#      deploy user's group able to read and add to it.
#   3. Installs the systemd unit and a sudoers rule letting the deploy user
#      restart this one service.
#   4. Stops the old `app-frontend` service and starts `shogunsushi` on the new
#      release. If the new one doesn't answer, it puts the old one back.
#
# Safe to run again.

set -euo pipefail

APP_DIR="${APP_DIR:-/home/urbancare/deploy/shogun-sushi}"
OLD_DIR="${OLD_DIR:-/home/urbancare/Shogun-Sushi}"
DEPLOY_USER="${DEPLOY_USER:-urbancare_admin}"
SERVICE_USER="${SERVICE_USER:-www-data}"
SERVICE=shogunsushi
OLD_SERVICE=app-frontend
PORT=3011

DATA_DIR="$APP_DIR/shared/data"
ENV_FILE="$APP_DIR/shared/env"
HERE="$(cd "$(dirname "$0")" && pwd)"

say() { printf '\n== %s\n' "$*"; }
[ "$(id -u)" = 0 ] || { echo "Run with sudo."; exit 1; }
[ -e "$APP_DIR/current/package.json" ] || { echo "No release at $APP_DIR/current — run deploy.sh first."; exit 1; }
[ -s "$ENV_FILE" ] || { echo "$ENV_FILE is missing — run scripts/set-admin-password.mjs first."; exit 1; }

healthy() { curl -fsS -m 10 -o /dev/null "http://127.0.0.1:$PORT/ka/menu"; }
wait_healthy() { local i; for i in $(seq 30); do healthy 2>/dev/null && return 0; sleep 1; done; return 1; }

# ── 1. Final data sync from the old checkout ─────────────────────────────
if [ -d "$OLD_DIR/data" ] && [ "$(readlink -f "$OLD_DIR/data")" != "$(readlink -f "$DATA_DIR")" ]; then
  say "Syncing $OLD_DIR/data -> $DATA_DIR"
  # --update: never replace a file that is newer on the destination side.
  rsync -a --update --itemize-changes "$OLD_DIR/data/" "$DATA_DIR/" | grep -v '/$' || true
  # Variants for anything that just arrived (no-op otherwise).
  ( cd "$APP_DIR/current" && sudo -u "$DEPLOY_USER" env MENU_DATA_DIR="$DATA_DIR" node scripts/build-media.mjs ) | tail -1
fi

# ── 2. Ownership ─────────────────────────────────────────────────────────
say "Setting ownership of $DATA_DIR"
chown -R "$SERVICE_USER:$DEPLOY_USER" "$DATA_DIR"
chmod -R u+rwX,g+rwX,o+rX,o-w "$DATA_DIR"
find "$DATA_DIR" -type d -exec chmod 2775 {} +   # setgid: new files keep the deploy group
chown "$DEPLOY_USER:$DEPLOY_USER" "$ENV_FILE"
chmod 600 "$ENV_FILE"                            # systemd reads it as root

# ── 3. systemd unit + sudoers rule ───────────────────────────────────────
say "Installing $SERVICE.service"
UNIT="/etc/systemd/system/$SERVICE.service"
[ -f "$UNIT" ] && ! cmp -s "$HERE/$SERVICE.service" "$UNIT" && cp -a "$UNIT" "$UNIT.before-$(date +%Y%m%d-%H%M%S)"
install -m 644 "$HERE/$SERVICE.service" "$UNIT"

SUDOERS="/etc/sudoers.d/$SERVICE"
printf '%s ALL=(root) NOPASSWD: /usr/bin/systemctl restart %s\n' "$DEPLOY_USER" "$SERVICE" > "$SUDOERS.tmp"
chmod 440 "$SUDOERS.tmp"
visudo -cf "$SUDOERS.tmp" >/dev/null && mv "$SUDOERS.tmp" "$SUDOERS" || { rm -f "$SUDOERS.tmp"; echo "sudoers rule failed validation — skipped"; }

systemctl daemon-reload

# ── 4. Switch services ───────────────────────────────────────────────────
say "Switching to $SERVICE"
systemctl stop "$SERVICE" 2>/dev/null || true
OLD_WAS_ACTIVE=0
if systemctl is-active --quiet "$OLD_SERVICE"; then OLD_WAS_ACTIVE=1; systemctl stop "$OLD_SERVICE"; fi
systemctl enable --quiet "$SERVICE"
systemctl restart "$SERVICE"

if wait_healthy; then
  systemctl disable --quiet "$OLD_SERVICE" 2>/dev/null || true
  echo "OK — $SERVICE is serving $(readlink "$APP_DIR/current") on 127.0.0.1:$PORT"
  echo "The old checkout ($OLD_DIR) and the old unit ($OLD_SERVICE.service, now disabled) are untouched; remove them once you're happy."
else
  echo "!! $SERVICE is not answering on :$PORT. Last log lines:"
  journalctl -u "$SERVICE" -n 25 --no-pager || true
  systemctl stop "$SERVICE" || true
  if [ "$OLD_WAS_ACTIVE" = 1 ]; then
    systemctl start "$OLD_SERVICE" && echo "Rolled back: $OLD_SERVICE is running again from $OLD_DIR."
  fi
  exit 1
fi

# ── Optional: HTTP/2 ─────────────────────────────────────────────────────
# Lets a browser fetch all of a page's photos over one connection instead of
# queueing them six at a time. Opt-in because on this nginx version the setting
# applies to the shared :443 listener, i.e. to every site on this server.
if [ "${1:-}" = "--http2" ]; then
  say "Enabling HTTP/2 in nginx"
  SITE=/etc/nginx/sites-available/shogunsushi.ge
  if grep -q 'listen 443 ssl http2' "$SITE"; then
    echo "already enabled"
  else
    cp -a "$SITE" "$SITE.before-http2"
    sed -i 's/listen 443 ssl;/listen 443 ssl http2;/' "$SITE"
    if nginx -t 2>/dev/null; then
      systemctl reload nginx && echo "HTTP/2 enabled"
    else
      mv "$SITE.before-http2" "$SITE"; echo "nginx config test failed — change reverted"
    fi
  fi
fi
