#!/usr/bin/env bash
#
# Build a release on the server and switch the live site to it.
# Run on the server as the deploy user (no sudo needed after the one-time setup):
#
#     ~/deploy/shogun-sushi/current/deploy/deploy.sh            # deploys origin/main
#     ~/deploy/shogun-sushi/current/deploy/deploy.sh <ref>      # a branch, tag or commit
#     PREPARE_ONLY=1 .../deploy.sh <ref>                        # build + test, don't switch
#     SKIP_FETCH=1 .../deploy.sh <ref>                          # don't contact GitHub first
#
# Layout (same convention as the other apps on this box):
#
#     $APP_DIR/releases/<timestamp>-<sha>/   one self-contained build per deploy
#     $APP_DIR/current  -> releases/...      what the service runs
#     $APP_DIR/previous -> releases/...      the one before, for rollback
#     $APP_DIR/shared/data/                  menu.json, uploads, photo variants
#     $APP_DIR/shared/env                    admin login secrets (see set-admin-password)
#
# Each release is built in its own directory and smoke-tested on a side port
# before anything changes for visitors. The switch itself is a symlink flip and
# a service restart: a second or two of downtime. If the new release doesn't
# answer after the restart, the script flips back by itself.

set -euo pipefail

APP_DIR="${APP_DIR:-/home/urbancare/deploy/shogun-sushi}"
REPO_URL="${REPO_URL:-https://github.com/1ArchAngeL1/Shogun-Sushi.git}"
SERVICE="${SERVICE:-shogunsushi}"
PORT="${PORT:-3011}"
SMOKE_PORT="${SMOKE_PORT:-3911}"
KEEP_RELEASES="${KEEP_RELEASES:-3}"
REF="${1:-origin/main}"

DATA_DIR="$APP_DIR/shared/data"
ENV_FILE="$APP_DIR/shared/env"

log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*" | tee -a "$APP_DIR/deploy.log"; }
die() { log "FAILED: $*"; exit 1; }

mkdir -p "$APP_DIR/releases" "$DATA_DIR"

# One deploy at a time.
exec 9>"$APP_DIR/.lock"
flock -n 9 || { echo "Another deploy is running."; exit 1; }

# ── Fetch ────────────────────────────────────────────────────────────────
if [ ! -d "$APP_DIR/repo.git" ]; then
  git clone --quiet --mirror "$REPO_URL" "$APP_DIR/repo.git"
elif [ "${SKIP_FETCH:-0}" != 1 ]; then
  # SKIP_FETCH=1 deploys a commit that was pushed straight into repo.git over
  # SSH and isn't on GitHub (yet); a normal fetch would prune it.
  git --git-dir="$APP_DIR/repo.git" fetch --quiet --prune origin '+refs/*:refs/*'
fi
# In a mirror, branches live at refs/heads/*: accept "origin/main" as "main".
SHA="$(git --git-dir="$APP_DIR/repo.git" rev-parse --verify --quiet "${REF#origin/}^{commit}")" \
  || die "unknown ref: $REF"
RELEASE="$APP_DIR/releases/$(date -u +%Y%m%d-%H%M%S)-${SHA:0:7}"
log "deploying $REF (${SHA:0:7}) -> $RELEASE"

mkdir "$RELEASE"
git --git-dir="$APP_DIR/repo.git" archive "$SHA" | tar -x -C "$RELEASE"
cd "$RELEASE"

# ── Build ────────────────────────────────────────────────────────────────
# `nice`: this box runs other production services; the build should yield to them.
nice -n 15 npm ci --no-audit --no-fund >> "$APP_DIR/deploy.log" 2>&1 || die "npm ci (see deploy.log)"
# `npm run build` first generates photo variants for anything new in the data
# dir (a no-op when there is nothing to do), then builds the app.
MENU_DATA_DIR="$DATA_DIR" nice -n 15 npm run build >> "$APP_DIR/deploy.log" 2>&1 || die "build (see deploy.log)"
log "built"

# ── Smoke test on a side port, against the real data ─────────────────────
check() { # check <port> — the menu renders and one of its photos is served
  local base="http://127.0.0.1:$1" html photo
  html="$(curl -fsS -m 20 "$base/ka/menu")" || return 1
  photo="$(printf '%s' "$html" | grep -o '/media/[a-f0-9]\{16\}-[0-9]*\.webp' | head -1)"
  [ -n "$photo" ] || { echo "no /media photos in the menu page"; return 1; }
  curl -fsS -m 20 -o /dev/null "$base$photo" || return 1
}
wait_for() { # wait_for <port> <seconds>
  local i
  for i in $(seq "$2"); do check "$1" >/dev/null 2>&1 && return 0; sleep 1; done
  check "$1"
}

(
  set -a; [ -r "$ENV_FILE" ] && . "$ENV_FILE"; set +a
  NODE_ENV=production MENU_DATA_DIR="$DATA_DIR" \
    exec node node_modules/next/dist/bin/next start -H 127.0.0.1 -p "$SMOKE_PORT"
) >> "$APP_DIR/deploy.log" 2>&1 &
SMOKE_PID=$!
trap 'kill "$SMOKE_PID" 2>/dev/null || true' EXIT
wait_for "$SMOKE_PORT" 30 || die "release did not pass the smoke test on :$SMOKE_PORT (see deploy.log)"
kill "$SMOKE_PID" 2>/dev/null || true
wait "$SMOKE_PID" 2>/dev/null || true
trap - EXIT
log "smoke test passed"

if [ "${PREPARE_ONLY:-0}" = 1 ]; then
  log "PREPARE_ONLY: release is ready at $RELEASE (not switched)"
  echo "$RELEASE"
  exit 0
fi

# ── Switch ───────────────────────────────────────────────────────────────
point() { # point <link> <target> — atomic symlink replace
  ln -sfn "$2" "$APP_DIR/.$1.tmp" && mv -T "$APP_DIR/.$1.tmp" "$APP_DIR/$1"
}
OLD="$(readlink "$APP_DIR/current" 2>/dev/null || true)"
point current "releases/$(basename "$RELEASE")"

if ! sudo -n /usr/bin/systemctl restart "$SERVICE" 2>/dev/null; then
  log "release is in place, but this user may not restart '$SERVICE' yet."
  log "one-time setup: sudo bash $APP_DIR/current/deploy/root-setup.sh"
  exit 0
fi

if wait_for "$PORT" 30; then
  [ -n "$OLD" ] && point previous "$OLD"
  log "live: $(basename "$RELEASE")"
else
  log "new release is not answering on :$PORT — rolling back"
  if [ -n "$OLD" ]; then
    point current "$OLD"
    sudo -n /usr/bin/systemctl restart "$SERVICE" || true
    wait_for "$PORT" 30 && log "rolled back to $(basename "$OLD")" || log "ROLLBACK ALSO NOT ANSWERING"
  fi
  exit 1
fi

# ── Tidy ─────────────────────────────────────────────────────────────────
# Keep the newest few releases, and never delete the live or previous one.
cd "$APP_DIR/releases"
keep="$(basename "$(readlink "$APP_DIR/current")") $(basename "$(readlink "$APP_DIR/previous" 2>/dev/null || echo -)")"
ls -1 | sort -r | tail -n +"$((KEEP_RELEASES + 1))" | while read -r old; do
  case " $keep " in *" $old "*) continue ;; esac
  rm -rf -- "${APP_DIR:?}/releases/$old"
  log "removed old release $old"
done
