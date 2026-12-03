#!/usr/bin/env bash
#
# Daily snapshot of the live menu and uploaded photos. Installed in the deploy
# user's crontab:
#
#     30 3 * * * /home/urbancare/deploy/shogun-sushi/current/deploy/backup.sh
#
# Each run creates $BACKUP_DIR/<date>/ holding menu.json, the admin's draft
# (menu-draft.json), the published history (menu-versions/) and uploads/. Files
# that haven't changed since the previous snapshot are hard links to it, so a
# fortnight of snapshots costs barely more disk than one. The photo variants
# (media/) are left out: `npm run media` regenerates them from the uploads.
#
# To restore: copy a snapshot's contents back over shared/data, run
# `npm run media` in the current release, and restart the service.
#
# NOTE: this lives on the same disk as the site. It protects against a bad edit
# or an accidental delete — not against losing the server.

set -euo pipefail

APP_DIR="${APP_DIR:-/home/urbancare/deploy/shogun-sushi}"
BACKUP_DIR="${BACKUP_DIR:-/home/urbancare/backups/shogun-sushi}"
KEEP="${KEEP:-14}"

SRC="$APP_DIR/shared/data"
[ -f "$SRC/menu.json" ] || { echo "backup: $SRC/menu.json not found" >&2; exit 1; }

mkdir -p "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%d-%H%M%S)"
LATEST="$(ls -1d "$BACKUP_DIR"/20* 2>/dev/null | tail -1 || true)"

rsync -a --exclude 'media/' --exclude '*.tmp' ${LATEST:+--link-dest="$LATEST"} "$SRC/" "$BACKUP_DIR/$STAMP/"

# Drop the oldest snapshots beyond $KEEP.
ls -1d "$BACKUP_DIR"/20* | head -n -"$KEEP" | while read -r old; do rm -rf -- "$old"; done
