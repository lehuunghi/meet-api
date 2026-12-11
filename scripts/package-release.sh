#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
output=$(realpath "${1:?Usage: package-release.sh DIST MEET_API_ORIGIN RELEASE_ORIGIN PRIVATE_KEY}")
api=${2:?Meet API origin required}
origin=${3:?Release origin required}
key=${4:?Signing key required}
bundle="$output/meet-school-linux-amd64.tar.gz"
[[ $api =~ ^https://[a-zA-Z0-9.-]+$ && $origin =~ ^https://[a-zA-Z0-9.-]+(/[a-zA-Z0-9._/-]+)?$ ]]
test -f "$bundle"
pub=$(openssl pkey -in "$key" -pubout | openssl base64 -A)
openssl dgst -sha256 -sign "$key" -out "$bundle.sig" "$bundle"
sed -e "s|@MEET_API_ORIGIN@|$api|g" -e "s|@RELEASE_ORIGIN@|${origin%/}|g" \
    -e "s|@RELEASE_KEY@|$pub|g" -e "/^@SYNC_PY@$/r $root/install/sync.py" \
    -e "/^@BACKUP_PY@$/r $root/install/backup.py" -e "/^@BACKUP_UNITS@$/r $root/install/backup-units.sh" \
    -e "/^@UPGRADE_PY@$/r $root/install/upgrade.py" \
    -e '/^@\(SYNC_PY\|BACKUP_PY\|BACKUP_UNITS\|UPGRADE_PY\)@$/d' "$root/install/ubuntu.sh" > "$output/install.sh"
printf '%s\n' "$output/install.sh" "$bundle" "$bundle.sig"
