#!/usr/bin/env bash
#
# One-time server setup. Needs root; everything afterwards (deploys, restarts,
# password changes) is done by the deploy user without sudo.
#
#     sudo bash /home/urbancare/deploy/shogun-sushi/current/deploy/root-setup.sh
#     sudo bash .../root-setup.sh --http2        # also turn on HTTP/2 (affects all sites, see step 5)
#     sudo bash .../root-setup.sh --skip-nginx   # leave nginx alone entirely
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
#   5. Points this site's nginx config at 127.0.0.1 and moves compression into
#      nginx. Checked with `nginx -t` first and reverted if anything fails.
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

HTTP2=0
SKIP_NGINX=0
for arg in "$@"; do
  case "$arg" in
    --http2) HTTP2=1 ;;
    --skip-nginx) SKIP_NGINX=1 ;;
    *) echo "Unknown option: $arg"; exit 1 ;;
  esac
done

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

# ── 5. nginx ─────────────────────────────────────────────────────────────
# Edits only this site's file. The result is checked with `nginx -t` before
# nginx is reloaded; if the check fails the file is put back as it was.
if [ "$SKIP_NGINX" = 1 ]; then
  say "Skipping nginx changes (--skip-nginx)"
  exit 0
fi
say "Updating nginx site"
SITE=/etc/nginx/sites-available/shogunsushi.ge
SNIPPET=/etc/nginx/snippets/shogunsushi-gzip.conf
BACKUP="$SITE.before-$(date +%Y%m%d-%H%M%S)"   # sites-available isn't included by nginx
cp -a "$SITE" "$BACKUP"

# a) The app now listens on 127.0.0.1 only. "localhost" also resolves to ::1
#    here, so nginx would try IPv6 first half the time and log a refused
#    connection before falling back.
sed -i 's#proxy_pass http://localhost:3011;#proxy_pass http://127.0.0.1:3011;#' "$SITE"

# b) Compress in nginx rather than in Node. Next gzips its HTML as it streams,
#    in tiny flushes, which compresses badly: the menu page went out at ~147 KB
#    where a single pass gives ~68 KB. Asking the app for an uncompressed body
#    lets nginx compress the whole response at once.
if ! grep -q 'shogunsushi-gzip.conf' "$SITE"; then
  cat > "$SNIPPET" <<'NGINX'
# Shogun Sushi: compress proxied responses here (see deploy/root-setup.sh).
gzip on;
gzip_comp_level 5;
gzip_min_length 512;
gzip_proxied any;
gzip_vary on;
# text/html is always included. text/x-component is Next's page-data format.
gzip_types text/css text/javascript application/javascript application/json
           text/x-component text/plain image/svg+xml application/manifest+json;
NGINX
  sed -i 's#^\([[:space:]]*\)client_max_body_size 10M;#&\n\1include snippets/shogunsushi-gzip.conf;#' "$SITE"
  sed -i 's#^\([[:space:]]*\)proxy_cache_bypass \$http_upgrade;#&\n\1proxy_set_header Accept-Encoding "";#' "$SITE"
fi

# c) Optional: HTTP/2, so a browser fetches a page's files over one connection
#    instead of opening six. Opt-in because on this nginx version the setting
#    belongs to the shared :443 listener — it turns HTTP/2 on for every site on
#    this server, not just this one.
if [ "$HTTP2" = 1 ]; then
  sed -i 's/listen 443 ssl;/listen 443 ssl http2;/' "$SITE"
fi

if cmp -s "$SITE" "$BACKUP"; then
  rm -f "$BACKUP"; echo "nginx site already up to date"
elif nginx -t >/dev/null 2>&1; then
  systemctl reload nginx
  sleep 1
  # Through nginx itself, with the real hostname and certificate.
  if curl -fsS -m 15 -o /dev/null --resolve shogunsushi.ge:443:127.0.0.1 https://shogunsushi.ge/ka/menu; then
    echo "nginx reloaded (previous version kept at $BACKUP)"
  else
    cp -a "$BACKUP" "$SITE"; nginx -t >/dev/null 2>&1 && systemctl reload nginx
    echo "!! the site did not answer through nginx after the change — nginx config reverted"
    exit 1
  fi
else
  nginx -t 2>&1 | tail -3 || true
  cp -a "$BACKUP" "$SITE"
  echo "!! nginx rejected the new config — reverted, nginx was not reloaded"
  exit 1
fi
