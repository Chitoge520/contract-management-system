#!/usr/bin/env bash
# Back up the Contract Register: database (SQLite .backup, safe while the program runs), original contracts,
# payment proofs, settings, the secret key, the compose / nginx configuration and the HTTPS certificate.
#
#   bash backup.sh                 normal daily backup (cron, 03:00)
#   bash backup.sh --tag pre-update  (used by deploy.sh)
#
# Backups: ~/backups/contract-register (folder 700, files 600), kept 14 days.
#   contract-register_<time>_<tag>.tar.gz   one per run: database, settings, configuration, list of uploaded files
#   files/                                  the uploaded files themselves, each content stored once (backup_files.py);
#                                           a file deleted in the program stays until no kept backup lists it
# An archive is only complete together with files/: always copy both.
# Every run writes one line to backup.log: "backup ok ..." or "backup FAILED ...".
# The files contain password hashes and the secret key: keep them as confidential, never send them by chat.
set -euo pipefail

APP=contract-register
APPS="${APPS_DIR:-$HOME/apps}"
DIR="$APPS/$APP"
GW="$APPS/gateway"
DEST="$HOME/backups/$APP"
KEEP_DAYS=14
TAG="daily"
[ "${1:-}" = "--tag" ] && TAG="${2:-manual}"

mkdir -p "$DEST"; chmod 700 "$DEST"
LOG="$DEST/backup.log"
STAMP="$(date +%Y%m%d_%H%M%S)"
OUT="$DEST/${APP}_${STAMP}_${TAG}.tar.gz"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "$(date '+%F %T') backup FAILED ($TAG): $*" >> "$LOG"; echo "[ERROR] $*" >&2; exit 1; }

exec 9>"$DEST/.lock"
flock -w 3600 9 || fail "另一个备份正在运行"
[ -d "$DIR/data" ] || fail "没有数据目录 $DIR/data"
mkdir -p "$TMP/data" "$TMP/config/gateway"

# everything in data/ except the live database files and the uploaded files, a consistent snapshot of the database,
# then the uploaded files (after the snapshot, so that every file it mentions is included)
(cd "$DIR" && tar -cf - --exclude='data/contracts.db' --exclude='data/contracts.db-wal' \
   --exclude='data/contracts.db-shm' --exclude='data/backups' --exclude='data/tmp' --exclude='data/files' data) | tar -xf - -C "$TMP" || fail "复制数据目录失败"
if [ -f "$DIR/data/contracts.db" ]; then
  python3 - "$DIR/data/contracts.db" "$TMP/data/contracts.db" <<'PY' || fail "数据库备份失败"
import sqlite3, sys
src = sqlite3.connect(sys.argv[1], timeout=60)
dst = sqlite3.connect(sys.argv[2])
src.backup(dst)
ok = dst.execute("PRAGMA integrity_check").fetchone()[0]
dst.close(); src.close()
if ok != "ok":
    sys.exit("integrity_check: " + ok)
PY
fi

FILES_INFO="files 0"
if [ -d "$DIR/data/files" ]; then
  FILES_INFO="$(python3 "$DIR/backup_files.py" store "$DIR/data/files" "$DEST/files" "$TMP/files.json" 2>&1)" \
    || fail "文件备份失败：$FILES_INFO"
else
  echo '[]' > "$TMP/files.json"
fi

# configuration needed to rebuild the server: compose, .env, nginx site, gateway config and certificate
for f in docker-compose.yml .env nginx-site.conf nginx-proxy.conf backup_files.py; do
  [ -f "$DIR/$f" ] && cp "$DIR/$f" "$TMP/config/"
done
for f in docker-compose.yml nginx.conf; do
  [ -f "$GW/$f" ] && cp "$GW/$f" "$TMP/config/gateway/"
done
[ -d "$GW/conf.d" ] && cp -r "$GW/conf.d" "$TMP/config/gateway/"
[ -d "$GW/certs" ] && cp -r "$GW/certs" "$TMP/config/gateway/"
[ -d "$GW/ca" ] && cp -r "$GW/ca" "$TMP/config/gateway/"      # intranet CA certificate (the private key is kept offline)

(umask 077; tar -czf "$OUT.part" -C "$TMP" files.json data config) || { rm -f "$OUT.part"; fail "打包失败"; }
chmod 600 "$OUT.part"; mv "$OUT.part" "$OUT"
find "$DEST" -maxdepth 1 -name "${APP}_*.tar.gz" -mtime +$KEEP_DAYS -delete
if [ -d "$DEST/files" ]; then
  CLEAN="$(python3 "$DIR/backup_files.py" prune "$DEST/files" "$DEST" 2>&1)" \
    || echo "$(date '+%F %T') backup WARNING ($TAG): $CLEAN" >> "$LOG"
fi
size="$(du -h "$OUT" | cut -f1)"
echo "$(date '+%F %T') backup ok ($TAG) $OUT $size; $FILES_INFO" >> "$LOG"
echo "BACKUP_FILE=$OUT"
