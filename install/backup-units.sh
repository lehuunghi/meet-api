#!/usr/bin/env bash
set -euo pipefail
base=/etc/meet-site
app=/opt/meet-site
umask 077
test -r "$base/central-id"
test -r "$app/backup.py"
if [[ ! -s $base/backup-identity.age ]]; then
  age-keygen -o "$base/backup-identity.age" 2>/dev/null
fi
age-keygen -y "$base/backup-identity.age" >"$base/backup-recipient"
cat >/etc/systemd/system/meet-site-backup.service <<'UNIT'
[Unit]
Description=Encrypt and back up Meet website to R2
After=network-online.target mariadb.service

[Service]
Type=oneshot
ExecStart=/usr/bin/python3 /opt/meet-site/backup.py --scheduled
Nice=10
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
UNIT
cat >/etc/systemd/system/meet-site-backup.timer <<'UNIT'
[Unit]
Description=Check for requested Meet backups

[Timer]
OnBootSec=5min
OnUnitInactiveSec=5min

[Install]
WantedBy=timers.target
UNIT
chmod 0644 /etc/systemd/system/meet-site-backup.{service,timer}
systemctl daemon-reload
systemctl enable --now meet-site-backup.timer
