#!/usr/bin/env bash
# Install or update the Contract Register on an intranet server with Docker (no internet needed, no sudo needed:
# run it as the operations account, which is in the docker group).
#
#   bash deploy.sh                     from the release folder uploaded to /tmp (contains the image file)
#   bash deploy.sh --rollback          go back to the previous version and the data backed up before the update
#
# What it does, in order (security standard, release procedure):
#   1. checks the SHA256 of the image file, loads it
#   2. backs up the data (backup.sh) before anything changes
#   3. starts the new version; health check on 127.0.0.1
#   4. installs the nginx site file, runs nginx -t, reloads only if the test passes
#   5. health check through nginx (HTTPS)
#   any failure in 3-5 -> the previous version and the backup are put back automatically
set -euo pipefail

APP=contract-register
APPS="${APPS_DIR:-$HOME/apps}"
DIR="$APPS/$APP"
GW="$APPS/gateway"
REL="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"   # the release folder this script came in
STAMP="$(date +%Y%m%d_%H%M%S)"

say() { echo; echo "==> $*"; }
die() { echo "[ERROR] $*" >&2; exit 1; }

command -v docker >/dev/null || die "Docker 未安装"
docker info >/dev/null 2>&1 || die "当前账号不能使用 Docker（需要在 docker 组里）"
docker compose version >/dev/null 2>&1 || die "缺少 docker compose 插件"
command -v curl >/dev/null || die "缺少 curl"

env_get() { { grep -E "^$1=" "$DIR/.env" 2>/dev/null || true; } | tail -1 | cut -d= -f2-; }
env_set() {   # env_set KEY VALUE  (creates or replaces one line in .env)
  touch "$DIR/.env"; chmod 600 "$DIR/.env"
  if grep -qE "^$1=" "$DIR/.env"; then sed -i "s|^$1=.*|$1=$2|" "$DIR/.env"; else echo "$1=$2" >> "$DIR/.env"; fi
}

app_health() {   # app_health PORT -> 0 when the home page and an API answer 200
  local port="$1" i
  for i in $(seq 1 45); do
    if [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/")" = 200 ] \
       && [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/api/auth/state")" = 200 ]; then
      return 0
    fi
    sleep 2
  done
  return 1
}

gw_test_reload() { (cd "$GW" && docker compose exec -T nginx nginx -t && docker compose exec -T nginx nginx -s reload); }

https_health() {   # https_health NAME PORT PATH
  [ "$(curl -sk -o /dev/null -w '%{http_code}' --resolve "$1:$2:127.0.0.1" "https://$1:$2$3")" = 200 ]
}

# ------------------------------------------------------------------ rollback
rollback() {
  local prev="$1" backup="$2"
  echo "[!] 回退到上一版本 ${prev:-（无）}"
  (cd "$DIR" && docker compose down) || true
  if [ -n "$backup" ] && [ -f "$backup" ]; then
    mv "$DIR/data" "$DIR/data.failed_$STAMP"
    if ! python3 "$DIR/backup_files.py" restore "$backup" "$HOME/backups/$APP/files" "$DIR/data" \
         --reuse "$DIR/data.failed_$STAMP"; then
      mv "$DIR/data.failed_$STAMP" "$DIR/data"
      die "备份无法恢复，数据保持原样，程序已停止：$backup"
    fi
    echo "    数据已恢复为更新前的备份：$backup（失败时的数据保留在 data.failed_$STAMP）"
  fi
  if [ -n "$prev" ]; then
    env_set APP_VERSION "$prev"
    (cd "$DIR" && docker compose up -d)
    app_health "$(env_get APP_PORT)" && echo "    已回到 $prev，运行正常" || echo "    [ERROR] 回退后仍无法启动，请查看 docker compose logs"
  fi
  if [ -f "$GW/conf.d/$APP.conf.prev" ]; then
    cp "$GW/conf.d/$APP.conf.prev" "$GW/conf.d/$APP.conf"
    gw_test_reload >/dev/null 2>&1 || true
  fi
}

if [ "${1:-}" = "--rollback" ]; then
  prev="$(env_get APP_VERSION_PREV)"; [ -n "$prev" ] || die "没有记录上一版本"
  backup="$(env_get LAST_PRE_UPDATE_BACKUP)"
  rollback "$prev" "$backup"
  env_set APP_VERSION_PREV ""
  exit 0
fi

# ------------------------------------------------------------------ 1. image
say "1/6 校验并加载镜像"
VERSION="$(cat "$REL/VERSION")"
IMG="$REL/$APP-$VERSION.tar"
if [ -f "$IMG" ]; then
  (cd "$REL" && sha256sum -c "$APP-$VERSION.tar.sha256") || die "镜像文件 SHA256 不一致，文件可能损坏或被替换"
  docker load -i "$IMG"
else
  echo "发布包里没有镜像文件，使用服务器上已有的 $APP:$VERSION（只更新配置和脚本）"
fi
docker image inspect "$APP:$VERSION" >/dev/null 2>&1 || die "服务器上没有镜像 $APP:$VERSION"
if [ -f "$REL/nginx-image.tar" ]; then
  (cd "$REL" && sha256sum -c nginx-image.tar.sha256) || die "nginx 镜像 SHA256 不一致"
  docker load -i "$REL/nginx-image.tar"
fi

# ------------------------------------------------------------------ gateway (first time only)
if [ ! -f "$GW/docker-compose.yml" ]; then
  say "首次安装：HTTPS 入口（nginx）"
  mkdir -p "$GW/conf.d" "$GW/certs"
  cp "$REL/gateway/docker-compose.yml" "$REL/gateway/nginx.conf" "$GW/"
  cp "$REL/gateway/conf.d/README.md" "$GW/conf.d/"
fi
# after the first install, nginx.conf and the gateway's docker-compose.yml are maintained in sipg-intranet
GW_RECREATE=0
SERVER_NAME="${SERVER_NAME:-$(env_get SERVER_NAME)}"
SERVER_NAME="${SERVER_NAME:-$(hostname -I | awk '{print $1}')}"
SERVER_NAME="$(echo "$SERVER_NAME" | tr ' ' ',' | tr -s ',')"     # stored comma-separated: 10.1.2.3,app.local
CERT_NEW=0
if [ ! -f "$GW/certs/server.crt" ]; then
  CERT_NEW=1
  # A small intranet CA (until the company has its own): employees install ca.crt once as a trusted root,
  # and every HTTPS site on this server signed by it is then trusted. After the first install the CA key is kept
  # offline on the administrator's PC; it is copied back only to sign a new server certificate.
  say "生成内网 CA 和 HTTPS 证书（$SERVER_NAME）"
  mkdir -p "$GW/ca"; chmod 700 "$GW/ca"
  if [ -f "$GW/ca/ca.crt" ] && [ ! -f "$GW/ca/ca.key" ]; then
    die "需要签发服务器证书，但内网 CA 私钥已离线保存。请把管理员电脑上的 ca.key 临时拷到 $GW/ca/（权限 600），重新运行，完成后再删除。不要生成新的 CA，否则所有电脑都要重装证书。"
  fi
  if [ ! -f "$GW/ca/ca.key" ]; then
    openssl req -x509 -newkey rsa:3072 -nodes -days 3650 -sha256 \
      -keyout "$GW/ca/ca.key" -out "$GW/ca/ca.crt" -subj "/CN=SIPG Bayport Intranet CA ($(hostname))/O=SIPG Bayport" \
      -addext "basicConstraints=critical,CA:TRUE,pathlen:0" -addext "keyUsage=critical,keyCertSign,cRLSign" >/dev/null 2>&1
    chmod 600 "$GW/ca/ca.key"
  fi
  san=""
  for n in $(echo "$SERVER_NAME" | tr ',' ' '); do
    if [[ "$n" =~ ^[0-9.]+$ ]]; then san="$san,IP:$n"; else san="$san,DNS:$n"; fi
  done
  first="${SERVER_NAME%%,*}"
  ext="$(mktemp)"
  printf 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=%s\n' "${san#,}" > "$ext"
  openssl req -new -newkey rsa:2048 -nodes -sha256 -keyout "$GW/certs/server.key" -out "$GW/certs/server.csr" \
    -subj "/CN=$first/O=SIPG Bayport" >/dev/null 2>&1
  # 825 days: the longest validity browsers accept for a server certificate
  openssl x509 -req -in "$GW/certs/server.csr" -CA "$GW/ca/ca.crt" -CAkey "$GW/ca/ca.key" -CAcreateserial \
    -CAserial "$GW/ca/ca.srl" -days 825 -sha256 -extfile "$ext" -out "$GW/certs/server.crt" >/dev/null 2>&1
  rm -f "$ext" "$GW/certs/server.csr"
  cat "$GW/certs/server.crt" "$GW/ca/ca.crt" > "$GW/certs/fullchain.crt"
  cp "$GW/ca/ca.crt" "$GW/certs/ca.crt"
  # keys are read by the nginx master (root); the CA certificate is public (downloadable at /ca.crt)
  chmod 600 "$GW/certs/server.key"; chmod 644 "$GW/certs/server.crt" "$GW/certs/fullchain.crt" "$GW/certs/ca.crt"
  chmod 755 "$GW/certs"
fi

# ------------------------------------------------------------------ program folder
mkdir -p "$DIR/data"
chmod 700 "$DIR" "$DIR/data"
if [ "$(stat -c %u "$DIR/data")" != 1000 ]; then   # the program runs as uid 1000 inside the container
  docker run --rm --user 0 --entrypoint chown -v "$DIR/data:/d" "$APP:$VERSION" -R 1000:1000 /d
fi
cp "$REL/docker-compose.yml" "$REL/backup.sh" "$REL/backup_files.py" "$REL/restore-check.sh" "$REL/deploy.sh" "$REL/nginx-site.conf" \
   "$REL/nginx-proxy.conf" "$REL/README-docker.md" "$DIR/"
env_set SERVER_NAME "$SERVER_NAME"
[ -n "$(env_get APP_PORT)" ] || env_set APP_PORT 8100
PORT="$(env_get APP_PORT)"
# the office portal owns 443 on this server; the contract system has its own HTTPS port
[ -n "$(env_get HTTPS_PORT)" ] || env_set HTTPS_PORT 8444
# office portal on 443 of the same server: "← 办公系统" link in the sidebar and on the sign-in page
[ -n "$(env_get PORTAL_URL)" ] || env_set PORTAL_URL "https://${SERVER_NAME%%,*}/"
HTTPS_PORT="$(env_get HTTPS_PORT)"
PREV="$(env_get APP_VERSION)"

# ------------------------------------------------------------------ 2. backup
say "2/6 更新前备份"
BACKUP=""
if [ -f "$DIR/data/contracts.db" ]; then
  BACKUP="$(bash "$DIR/backup.sh" --tag pre-update | awk '/^BACKUP_FILE=/{print substr($0,13)}')"
  [ -n "$BACKUP" ] && [ -f "$BACKUP" ] || die "备份失败，未做任何更改"
  echo "已备份：$BACKUP"
else
  echo "首次安装，没有需要备份的数据"
fi
env_set LAST_PRE_UPDATE_BACKUP "$BACKUP"

# ------------------------------------------------------------------ 3. start new version
say "3/6 启动 $APP:$VERSION（上一版本：${PREV:-无}）"
env_set APP_VERSION "$VERSION"
if ! (cd "$DIR" && docker compose up -d --remove-orphans) || ! app_health "$PORT"; then
  (cd "$DIR" && docker compose logs --tail 60 app) || true
  rollback "$PREV" "$BACKUP"; die "新版本没有正常启动，已回退"
fi
echo "程序本机检查通过（http://127.0.0.1:$PORT）"

# ------------------------------------------------------------------ 4. nginx site
say "4/6 nginx 配置"
[ -f "$GW/conf.d/$APP.conf" ] && cp "$GW/conf.d/$APP.conf" "$GW/conf.d/$APP.conf.prev"
names="$(echo "$SERVER_NAME" | tr ',' ' ')"
first="${names%% *}"                     # address used for links and the HTTPS checks
sed -e "s|__SERVER_NAME__|$names|g" -e "s|__APP_PORT__|$PORT|g" -e "s|__HTTPS_PORT__|$HTTPS_PORT|g" \
  "$DIR/nginx-site.conf" > "$GW/conf.d/$APP.conf"
cp "$DIR/nginx-proxy.conf" "$GW/conf.d/$APP.proxy"
# office portal (front page on 80/443): installed only on a server that has none yet. After that the portal and
# portal.conf are maintained in the sipg-intranet repository and a contract-system release never overwrites them.
rm -f "$GW/conf.d/portal.conf.prev"
PORTAL_NEW=0
if [ ! -f "$GW/conf.d/portal.conf" ]; then
  PORTAL_NEW=1
  sed -e "s|__SERVER_NAME__|$names|g" "$REL/gateway/conf.d/portal.conf" > "$GW/conf.d/portal.conf"
fi
if [ ! -f "$GW/portal/index.html" ]; then
  mkdir -p "$GW/portal"
  for f in index.html install-ca.bat; do sed -e "s|__HOST__|$first|g" "$REL/gateway/portal/$f" > "$GW/portal/$f"; done
  cp "$REL/gateway/portal/portal.css" "$REL/gateway/portal/portal.svg" "$REL/gateway/portal/portal.js" "$GW/portal/"
  chmod 755 "$GW/portal"; chmod 644 "$GW/portal/"*
fi
if [ "$CERT_NEW" = 1 ] || [ "$GW_RECREATE" = 1 ] || ! (cd "$GW" && docker compose ps --status running nginx 2>/dev/null | grep -q nginx); then
  # (re)create the container so it sees the certificate folder as it is now
  (cd "$GW" && docker compose up -d --force-recreate)
  sleep 2
fi
if ! gw_test_reload; then
  echo "[!] nginx -t 未通过，恢复原配置"
  if [ -f "$GW/conf.d/$APP.conf.prev" ]; then cp "$GW/conf.d/$APP.conf.prev" "$GW/conf.d/$APP.conf"; else rm -f "$GW/conf.d/$APP.conf"; fi
  [ "$PORTAL_NEW" = 1 ] && rm -f "$GW/conf.d/portal.conf"
  [ -f "$GW/docker-compose.yml.prev_$STAMP" ] && cp "$GW/docker-compose.yml.prev_$STAMP" "$GW/docker-compose.yml"
  [ -f "$GW/nginx.conf.prev_$STAMP" ] && cp "$GW/nginx.conf.prev_$STAMP" "$GW/nginx.conf"
  (cd "$GW" && docker compose up -d) >/dev/null 2>&1 || true
  gw_test_reload || true
  rollback "$PREV" "$BACKUP"; die "nginx 配置错误，已回退"
fi

# ------------------------------------------------------------------ 5. through nginx
say "5/6 HTTPS 检查"
sleep 1
if ! https_health "$first" "$HTTPS_PORT" /api/auth/state || ! https_health "$first" 443 /; then
  rollback "$PREV" "$BACKUP"; die "通过 nginx 访问失败，已回退"
fi
echo "门户 https://$first 正常；合同系统 https://$first:$HTTPS_PORT 正常"
env_set APP_VERSION_PREV "$PREV"

# ------------------------------------------------------------------ 6. daily backup
say "6/6 每日备份"
line="0 3 * * * bash $DIR/backup.sh >/dev/null 2>&1"
{ { crontab -l 2>/dev/null || true; } | { grep -v "$DIR/backup.sh" || true; }; echo "$line"; } | crontab -
echo "每天 03:00 备份到 ~/backups/$APP（保留 14 天，日志 ~/backups/$APP/backup.log）"

# keep the current and the previous image, drop older ones
for img in $(docker image ls "$APP" --format '{{.Tag}}' | { grep -vxF -e "$VERSION" -e "${PREV:-none}" || true; }); do
  docker image rm "$APP:$img" >/dev/null 2>&1 || true
done

echo
echo "完成：$APP $VERSION 已上线 → https://$first:$HTTPS_PORT（门户 https://$first）"
echo "  同事只需记住门户 https://$first ；第一次使用按门户页上的说明安装内网证书。"
echo "  回退到上一版本：bash $DIR/deploy.sh --rollback"
