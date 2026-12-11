#!/usr/bin/env python3
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time
import urllib.request

BASE = Path("/etc/meet-site")
APP = Path("/opt/meet-site")
target = BASE / "central.json"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


opener = urllib.request.build_opener(NoRedirect)


def central_request(path, body=None):
    origin = (BASE / "central-origin").read_text().strip()
    token = (BASE / "central-token").read_text().strip()
    site = (BASE / "central-id").read_text().strip()
    req = urllib.request.Request(
        origin + path, data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization": "Bearer " + token, "X-Meet-Site": site, "Content-Type": "application/json"},
    )
    with opener.open(req, timeout=15) as response:
        return json.loads(response.read(65537))


def fetch_config():
    config = central_request("/v1/config")
    if config.get("id") != (BASE / "central-id").read_text().strip() or config.get("domain") != (BASE / "domain").read_text().strip():
        raise ValueError("Central config does not belong to this website")
    return config


def installed_version():
    local = BASE / "release-version"
    if local.is_file():
        value = local.read_text().strip()
    else:
        try:
            with opener.open("http://127.0.0.1:18080/api/health", timeout=3) as response:
                value = json.loads(response.read(2048)).get("commit", "")
        except OSError:
            return ""
    return value if re.fullmatch("[a-f0-9]{40}", value) else ""


def sync():
    previous = json.loads(target.read_text()) if target.is_file() else None
    settings = fetch_config()
    if settings != previous:
        fd, name = tempfile.mkstemp(dir=BASE, prefix="central.")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as file:
                json.dump(settings, file)
            os.chown(name, 0, BASE.stat().st_gid)
            os.chmod(name, 0o640)
            os.replace(name, target)
        finally:
            Path(name).unlink(missing_ok=True)
    if not (BASE / "installed").is_file():
        return
    version = installed_version()
    update = settings.get("update")
    marker = BASE / "upgrade-status"
    status = json.loads(marker.read_text()) if marker.is_file() else {}
    same_target = bool(update and status.get("target") == update.get("version"))
    if version:
        report = {"version": version}
        if same_target and status.get("error"):
            report["updateError"] = status["error"]
        central_request("/v1/client-status", report)
    if update and update.get("version") != version:
        wait = 120 if status.get("error") == "busy" else 1800
        if same_target and time.time() - status.get("time", 0) < wait:
            return
        subprocess.run(["systemctl", "start", "--no-block", "meet-site-upgrade.service"], check=True)


if __name__ == "__main__":
    sync()
