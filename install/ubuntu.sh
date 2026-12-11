#!/usr/bin/env bash
set -euo pipefail
umask 077
api='@MEET_API_ORIGIN@'
releases='@RELEASE_ORIGIN@'
public_key='@RELEASE_KEY@'
account=meet-site
base=/etc/meet-site
app=/opt/meet-site
data=/var/lib/meet-site
docroot=/var/lib/meet-site-acme
vhost=/etc/nginx/sites-enabled/meet-site.conf
origin_pattern='^https://[a-zA-Z0-9.-]+$'
domain_pattern='^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$'
die() { printf '%s\n' "$*" >&2; exit 1; }
[[ $EUID = 0 ]] || die 'Chạy bộ cài với sudo.'
[[ $api =~ $origin_pattern && $releases == https://* && $public_key != @* ]] || die 'Bộ cài chưa được đóng gói.'
. /etc/os-release
[[ $ID = ubuntu && $VERSION_ID = 24.04 && $(uname -m) = x86_64 ]] || die 'Cần Ubuntu 24.04 x86_64.'
exec 9>/run/lock/meet-site-install
flock -n 9 || die 'Một lượt cài khác đang chạy.'
install_backup() {
  cat >"$app/backup.py" <<'PY'
@BACKUP_PY@
PY
  chmod 0750 "$app/backup.py"
  bash <<'BACKUP_UNITS'
@BACKUP_UNITS@
BACKUP_UNITS
  printf 'Lưu khóa khôi phục VPS riêng: %s\n' "$base/backup-identity.age"
}

install_updates() {
  if [[ -s $base/release.pub ]] && ! cmp -s "$base/release.pub" <(printf '%s' "$public_key" | openssl base64 -d -A); then
    die 'Khóa phát hành khác khóa đã lưu trên VPS.'
  fi
  printf '%s' "$public_key" | openssl base64 -d -A >"$base/release.pub"
  printf '%s\n' "$releases" >"$base/release-origin"
  cat >"$app/sync.py" <<'PY'
@SYNC_PY@
PY
  cat >"$app/upgrade.py" <<'PY'
@UPGRADE_PY@
PY
  chmod 0750 "$app/sync.py" "$app/upgrade.py"
  cat >/etc/systemd/system/meet-site-upgrade.service <<'UNIT'
[Unit]
Description=Install a signed update for Meet website
After=network-online.target mariadb.service

[Service]
Type=oneshot
ExecStart=/usr/bin/python3 /opt/meet-site/upgrade.py
TimeoutStartSec=25min
NoNewPrivileges=true
ProtectHome=true
PrivateTmp=true
UNIT
  chmod 0644 /etc/systemd/system/meet-site-upgrade.service
  systemctl daemon-reload
}

if [[ ${1:-} = --enable-backup ]]; then
  [[ -f $base/installed ]] || die 'Cần cài website Meet trước.'
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get install -y --no-install-recommends age
  install_backup
  exit 0
fi
if [[ ${1:-} = --enable-updates ]]; then
  [[ -f $base/installed && $(<"$base/central-origin") = "$api" ]] || die 'Bộ cài không khớp với Meet API của website.'
  install_updates
  systemctl start meet-site-sync.service
  exit 0
fi
[[ $# = 0 ]] || die 'Tùy chọn hỗ trợ: --enable-backup, --enable-updates.'
[[ ! -e $base/installed ]] || die 'Website đã được cài. Dùng bản nâng cấp đã kiểm thử để đổi phiên bản.'
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends ca-certificates curl nginx mariadb-server redis-server certbot openssl python3 age
curl --proto '=https' --proto-redir '=https' --max-time 600 -fsSL "$releases/meet-school-linux-amd64.tar.gz" -o "$tmp/bundle.tar.gz"
curl --proto '=https' --proto-redir '=https' --max-time 30 -fsSL "$releases/meet-school-linux-amd64.tar.gz.sig" -o "$tmp/bundle.sig"
printf '%s' "$public_key" | openssl base64 -d -A >"$tmp/release.pub"
openssl dgst -sha256 -verify "$tmp/release.pub" -signature "$tmp/bundle.sig" "$tmp/bundle.tar.gz"
mkdir "$tmp/bundle"
tar --no-same-owner --no-same-permissions -xzf "$tmp/bundle.tar.gz" -C "$tmp/bundle"
[[ -f $tmp/bundle/meet && -f $tmp/bundle/web/index.html ]] || die 'Gói cài thiếu dịch vụ hoặc giao diện.'

if [[ ! -e $base/domain ]]; then
  read -r -p 'Tên miền website (đã trỏ DNS về máy này): ' domain </dev/tty
  domain=${domain,,}
else
  domain=$(<"$base/domain")
fi
[[ ${#domain} -le 253 && $domain =~ $domain_pattern ]] || die 'Tên miền không hợp lệ.'
if [[ ! -e $vhost ]]; then
  nginx -T >"$tmp/nginx.txt" 2>&1 || die 'Cấu hình Nginx hiện tại không hợp lệ.'
  awk -v domain="$domain" '$1=="server_name" {for (i=2;i<=NF;i++) {sub(/;$/, "", $i); if ($i==domain) found=1}} END {exit !found}' "$tmp/nginx.txt" &&
    die 'Tên miền đang dùng trong cấu hình Nginx khác.'
fi

if ! id "$account" >/dev/null 2>&1; then
  useradd --system --user-group --home-dir "$data" --shell /usr/sbin/nologin "$account"
fi
[[ $(id -u "$account") != 0 && $(getent passwd "$account" | cut -d: -f6) = "$data" ]] || die 'Tên tài khoản hệ thống đang được sử dụng.'
install -d -o root -g "$account" -m 0750 "$base"
install -d -o "$account" -g "$account" -m 0750 "$data/config"
install -d -m 0755 "$app" "$app/web" "$docroot/.well-known/acme-challenge"
install -m 0755 "$tmp/bundle/meet" "$app/meet"
cp -R "$tmp/bundle/web/." "$app/web/"
chmod -R a+rX "$app/web"
if [[ -s $tmp/bundle/release-version ]]; then
  install -m 0600 "$tmp/bundle/release-version" "$base/release-version"
fi
printf '%s\n' "$domain" >"$base/domain"
printf '%s\n' "$api" >"$base/central-origin"
if [[ ! -s $base/central-token ]]; then
  openssl rand -hex 32 >"$base/central-token"
fi
chgrp "$account" "$base/central-token"
chmod 0640 "$base/central-token"

if [[ ! -s $base/mysql-password ]]; then
  openssl rand -hex 24 >"$base/mysql-password"
fi
sql_password=$(<"$base/mysql-password")
[[ $sql_password =~ ^[a-f0-9]{48}$ ]] || die 'Mật khẩu SQL cục bộ không hợp lệ.'
systemctl start mariadb nginx
mariadb --protocol=SOCKET <<SQL
CREATE DATABASE IF NOT EXISTS meet_site CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS 'meet_site'@'127.0.0.1' IDENTIFIED BY '$sql_password';
GRANT ALL PRIVILEGES ON meet_site.* TO 'meet_site'@'127.0.0.1';
SQL
printf 'meet_site:%s@tcp(127.0.0.1:3306)/meet_site?parseTime=true&charset=utf8mb4\n' "$sql_password" >"$base/mysql-dsn"
chgrp "$account" "$base/mysql-dsn"
chmod 0640 "$base/mysql-dsn"
unset sql_password

cat >/etc/systemd/system/meet-site-redis.service <<UNIT
[Unit]
Description=Redis for Meet website
[Service]
User=$account
Group=$account
RuntimeDirectory=meet-site-redis
RuntimeDirectoryMode=0700
ExecStart=/usr/bin/redis-server --port 0 --unixsocket /run/meet-site-redis/redis.sock --unixsocketperm 700 --save ""
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
[Install]
WantedBy=multi-user.target
UNIT
cat >"$base/website.env" <<ENV
APP_ORIGIN=https://$domain
HTTP_LISTEN=127.0.0.1:18080
CONFIG_DIR=$data/config
MYSQL_DSN_FILE=$base/mysql-dsn
REDIS_URL=unix:///run/meet-site-redis/redis.sock
MEET_CENTRAL_URL=$api
MEET_CENTRAL_TOKEN_FILE=$base/central-token
MEET_CENTRAL_CONFIG=$base/central.json
ENV
cat >/etc/systemd/system/meet-site.service <<UNIT
[Unit]
Description=Meet School website
After=network-online.target mariadb.service meet-site-redis.service
Requires=meet-site-redis.service
[Service]
User=$account
Group=$account
EnvironmentFile=$base/website.env
ExecStartPre=$app/meet migrate
ExecStart=$app/meet
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=$data/config
[Install]
WantedBy=multi-user.target
UNIT

write_vhost() {
  test ! -e "$vhost" || cp "$vhost" "$tmp/last-vhost"
  cat >"$tmp/vhost" <<NGINX
# Created by Meet API standalone installer
server {
  listen 80;
  server_name $domain;
  location ^~ /.well-known/acme-challenge/ { root $docroot; }
  location / { return 301 https://\$host\$request_uri; }
}
NGINX
  if [[ $1 = tls ]]; then
    cat >>"$tmp/vhost" <<NGINX
server {
  listen 443 ssl;
  server_name $domain;
  ssl_certificate /etc/letsencrypt/live/$domain/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/$domain/privkey.pem;
  root $app/web;
  client_max_body_size 32m;
  add_header X-Content-Type-Options nosniff always;
  add_header X-Frame-Options SAMEORIGIN always;
  add_header Referrer-Policy strict-origin-when-cross-origin always;
  location = /.well-known/meet-api-enrollment {
    root $docroot;
    default_type text/plain;
    add_header Cache-Control "no-store";
    try_files \$uri =404;
  }
  location /api/ {
    proxy_pass http://127.0.0.1:18080;
    proxy_http_version 1.1;
    proxy_set_header Host \$host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Real-IP \$remote_addr;
    proxy_set_header Upgrade \$http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_buffering off;
    proxy_read_timeout 3600;
  }
  location = / {
    proxy_pass http://127.0.0.1:18080/website;
    proxy_set_header Host \$host;
    proxy_intercept_errors on;
    error_page 418 =200 /index.html;
  }
  location ~ ^/(khoa-hoc/|bai-giang/|chinh-sach/|bai-viet/|sitemap\.xml$|robots\.txt$) {
    proxy_pass http://127.0.0.1:18080;
    proxy_set_header Host \$host;
    proxy_set_header X-Forwarded-Proto https;
  }
  location / { try_files \$uri \$uri/ /index.html; }
}
NGINX
  fi
  install -m 0644 "$tmp/vhost" "$vhost"
  if ! nginx -t; then
    if [[ -f $tmp/last-vhost ]]; then cp "$tmp/last-vhost" "$vhost"; else rm -f "$vhost"; fi
    die 'Cấu hình Nginx mới không hợp lệ.'
  fi
  systemctl reload nginx
}

[[ ! -e $vhost || $(head -n1 "$vhost") = '# Created by Meet API standalone installer' ]] || die 'Không thể thay thế cấu hình Nginx hiện tại.'
if [[ ! -s /etc/letsencrypt/live/$domain/fullchain.pem ]]; then
  write_vhost http
  certbot certonly --webroot -w "$docroot" -d "$domain" --cert-name "$domain" \
    --agree-tos --register-unsafely-without-email --non-interactive --keep-until-expiring
fi
write_vhost tls
install -d -m 0755 /etc/letsencrypt/renewal-hooks/deploy
cat >/etc/letsencrypt/renewal-hooks/deploy/meet-site-reload <<'HOOK'
#!/bin/sh
nginx -t && systemctl reload nginx
HOOK
chmod 0755 /etc/letsencrypt/renewal-hooks/deploy/meet-site-reload

# The proof is public, while its preimage remains on this VPS.
sha256sum < <(tr -d '\n' <"$base/central-token") | cut -d' ' -f1 >"$tmp/proof"
install -m 0644 "$tmp/proof" "$docroot/.well-known/meet-api-enrollment"
trap 'rm -f -- "$docroot/.well-known/meet-api-enrollment"; rm -rf -- "$tmp"' EXIT
python3 - "$api" "$domain" "$base" <<'PY'
import json, pathlib, re, sys, urllib.request
from urllib.error import HTTPError

api, domain, base = sys.argv[1:]
base = pathlib.Path(base)
credential = (base / "central-token").read_text().strip()
request = urllib.request.Request(
    api + "/v1/enroll",
    data=json.dumps({"domain": domain, "credential": credential}).encode(),
    headers={"Content-Type": "application/json"},
)

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

try:
    with urllib.request.build_opener(NoRedirect).open(request, timeout=25) as response:
        site = json.loads(response.read(8192))
except HTTPError as error:
    raise SystemExit(f"Đăng ký Meet API thất bại (HTTP {error.code}). Kiểm tra domain đã được cấp và DNS đúng.")
if site.get("domain") != domain or not re.fullmatch("[a-f0-9]{32}", site.get("id", "")):
    raise SystemExit("Meet API trả về website không hợp lệ.")
(base / "central-id").write_text(site["id"] + "\n")
PY
rm -f "$docroot/.well-known/meet-api-enrollment"

install_updates
python3 "$app/sync.py"
cat >/etc/systemd/system/meet-site-sync.service <<UNIT
[Unit]
Description=Sync Meet website configuration
After=network-online.target
[Service]
Type=oneshot
ExecStart=/usr/bin/python3 $app/sync.py
NoNewPrivileges=true
ProtectHome=true
ProtectSystem=strict
ReadWritePaths=$base
UNIT
cat >/etc/systemd/system/meet-site-sync.timer <<'UNIT'
[Unit]
Description=Refresh Meet settings
[Timer]
OnBootSec=30s
OnUnitActiveSec=60s
[Install]
WantedBy=timers.target
UNIT

if [[ ! -e $data/config/setup-token ]]; then
  openssl rand -hex 32 >"$data/config/setup-token"
fi
chown "$account:$account" "$data/config/setup-token"
chmod 0600 "$data/config/setup-token"
systemctl daemon-reload
systemctl enable --now meet-site-redis meet-site meet-site-sync.timer
for _ in {1..35}; do
  if curl --max-time 5 --fail --silent "http://127.0.0.1:18080/api/health" > /dev/null; then
    install_backup
    touch "$base/installed"
    printf '\nWebsite: https://%s\nKhởi tạo quản trị: https://%s/setup\nMã khởi tạo: %s\n' "$domain" "$domain" "$(<"$data/config/setup-token")"
    exit 0
  fi
  sleep 2
done
die 'Website chưa sẵn sàng. Kiểm tra journalctl -u meet-site và chạy lại bộ cài.'
