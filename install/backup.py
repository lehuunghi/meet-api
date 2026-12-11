#!/usr/bin/env python3
"""Archive one Ubuntu website, encrypt locally, and stream parts to Meet API."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile
import time
import urllib.request
from urllib.error import HTTPError, URLError

BASE = Path("/etc/meet-site")
DATA = Path("/var/lib/meet-site")
RECIPIENT = BASE / "backup-recipient"
IDENTITY = BASE / "backup-identity.age"
STAMP = DATA / "last-vps-backup"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def credentials():
    return {name: (BASE / name).read_text().strip() for name in ("central-origin", "central-token", "central-id")}


def call(config, path, method="GET", payload=None, retry=False):
    headers = {
        "Authorization": "Bearer " + config["central-token"],
        "X-Meet-Site": config["central-id"],
    }
    if isinstance(payload, dict):
        payload = json.dumps(payload).encode()
        headers["Content-Type"] = "application/json"
    elif payload is not None:
        headers["Content-Type"] = "application/octet-stream"
    request = urllib.request.Request(config["central-origin"] + path, data=payload, method=method, headers=headers)
    opener = urllib.request.build_opener(NoRedirect)
    for attempt in range(3 if retry else 1):
        try:
            with opener.open(request, timeout=90) as response:
                return json.loads(response.read(65536))
        except HTTPError as error:
            if not retry or error.code not in (408, 429, 500, 502, 503, 504) or attempt == 2:
                raise RuntimeError(f"Meet API returned HTTP {error.code}") from None
        except (TimeoutError, URLError):
            if not retry or attempt == 2:
                raise
        time.sleep(2 ** attempt)
    raise RuntimeError("Meet API did not respond")


def safe_member(member):
    if member.name == "etc/meet-site/backup-identity.age" or member.issym() or member.islnk():
        return None
    return member


def make_archive(work):
    sql = work / "meet_site.sql"
    with sql.open("wb") as output:
        subprocess.run(["mariadb-dump", "--single-transaction", "--quick", "--routines", "--events",
                        "--databases", "meet_site"], stdout=output, check=True)
    archive = work / "website.tar.gz"
    with tarfile.open(archive, "w:gz") as output:
        output.add(sql, arcname="database/meet_site.sql")
        for path in (BASE, DATA / "config", Path("/opt/meet-site"),
                     Path("/etc/nginx/sites-enabled/meet-site.conf"),
                     Path("/etc/systemd/system/meet-site.service"),
                     Path("/etc/systemd/system/meet-site-redis.service"),
                     Path("/etc/systemd/system/meet-site-sync.service"),
                     Path("/etc/systemd/system/meet-site-sync.timer"),
                     Path("/etc/systemd/system/meet-site-upgrade.service"),
                     Path("/etc/systemd/system/meet-site-backup.service"),
                     Path("/etc/systemd/system/meet-site-backup.timer")):
            if path.exists():
                output.add(path, arcname=str(path).lstrip("/"), filter=safe_member)
    encrypted = work / "website.tar.gz.age"
    subprocess.run(["age", "--encrypt", "-r", RECIPIENT.read_text().strip(), "-o", encrypted, archive], check=True)
    return encrypted


def upload(config, archive):
    created = call(config, "/v1/site-backups", "POST")
    endpoint = "/v1/site-backups/" + created["id"]
    parts = []
    try:
        if archive.stat().st_size > created["partSize"] * created["maxParts"]:
            raise RuntimeError("Encrypted archive exceeds the configured upload limit")
        with archive.open("rb") as source:
            while chunk := source.read(created["partSize"]):
                parts.append(call(config, f"{endpoint}/parts/{len(parts) + 1}", "PUT", chunk, retry=True))
        call(config, endpoint + "/complete", "POST", {"parts": parts}, retry=True)
    except BaseException:
        try:
            call(config, endpoint, "DELETE")
        except Exception:
            pass
        raise


def run(scheduled):
    with open("/run/lock/meet-site-backup", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        config = credentials()
        state = call(config, "/v1/config")
        requested = state.get("backupRequestedAt") or 0
        if scheduled:
            last = json.loads(STAMP.read_text()) if STAMP.is_file() else {}
            if time.time() - last.get("started", 0) < 86400 and requested <= last.get("requested", 0):
                return
        if not RECIPIENT.is_file() or not IDENTITY.is_file():
            raise RuntimeError("Backup encryption has not been initialized")
        # A request submitted during this upload is handled on the next timer run.
        started = int(time.time())
        with tempfile.TemporaryDirectory(prefix="backup-", dir=DATA) as tmp:
            upload(config, make_archive(Path(tmp)))
        temporary_stamp = STAMP.with_suffix(".tmp")
        temporary_stamp.write_text(json.dumps({"started": started, "requested": requested}) + "\n")
        temporary_stamp.replace(STAMP)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--scheduled", action="store_true")
    args = parser.parse_args()
    os.umask(0o077)
    run(args.scheduled)
