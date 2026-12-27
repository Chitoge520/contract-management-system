#!/usr/bin/env bash
# Restore drill (security standard: before go-live and every quarter). Read-only for the running system:
# unpacks a backup into a temporary folder, starts the same program version on it in a temporary container
# (127.0.0.1 only), checks that it starts, the database is intact and the data is there, then removes everything.
#
#   bash restore-check.sh                       newest backup
#   bash restore-check.sh <backup .tar.gz>
set -euo pipefail

APP=contract-register
DIR="${APPS_DIR:-$HOME/apps}/$APP"
DEST="$HOME/backups/$APP"
FILE="${1:-$(ls -1t "$DEST"/${APP}_*.tar.gz 2>/dev/null | head -1)}"
[ -n "$FILE" ] && [ -f "$FILE" ] || { echo "[ERROR] 没有找到备份文件"; exit 1; }
VERSION="$(grep -E '^APP_VERSION=' "$DIR/.env" | cut -d= -f2)"
TMP="$(mktemp -d)"
NAME="${APP}-restore-check-$$"
PORT=18199
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$TMP"; }
trap cleanup EXIT

echo "备份文件：$FILE"
python3 "$DIR/backup_files.py" restore "$FILE" "$DEST/files" "$TMP/data" --link   # every uploaded file is verified
[ -f "$TMP/data/secret.key" ] || { echo "[ERROR] 备份中缺少密钥文件 secret.key"; exit 1; }

python3 - "$TMP/data/contracts.db" <<'PY'
import sqlite3, sys
c = sqlite3.connect(sys.argv[1])
assert c.execute("PRAGMA integrity_check").fetchone()[0] == "ok", "integrity_check failed"
n = {t: c.execute(f"SELECT count(*) FROM {t}").fetchone()[0] for t in ("users", "contracts", "audit_log")}
import os
root = os.path.join(os.path.dirname(sys.argv[1]), "files")
want = [("contracts", ""), ("payment_files", "payments"), ("project_files", "projects")]
have = {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}
lost = [f for t, d in want if t in have for (f,) in c.execute(f"SELECT stored_name FROM {t}") if not os.path.isfile(os.path.join(root, d, f))]
assert not lost, "files missing in backup: %s" % lost[:5]
print("数据库中登记的文件全部存在")
print("数据库完整；用户 %(users)d，合同 %(contracts)d，审计记录 %(audit_log)d" % n)
assert n["users"] > 0, "no users in backup"
PY

docker run -d --name "$NAME" --read-only --tmpfs /tmp:size=256m --cap-drop ALL \
  --security-opt no-new-privileges:true -e HOME=/tmp -e CMS_TRUST_PROXY=1 \
  -p "127.0.0.1:$PORT:8000" -v "$TMP/data:/app/data" "$APP:$VERSION" >/dev/null
for _ in $(seq 1 45); do
  state="$(curl -s "http://127.0.0.1:$PORT/api/auth/state" || true)"
  case "$state" in *needs_setup*) break;; esac
  sleep 2
done
case "$state" in
  *'"needs_setup":false'*) echo "临时容器用备份数据启动成功（$APP:$VERSION），登录数据完整";;
  *) echo "[ERROR] 用备份数据启动失败：$state"; docker logs --tail 40 "$NAME"; exit 1;;
esac
echo "restore check ok"
echo "$(date '+%F %T') restore check ok $FILE" >> "$DEST/backup.log"
