#!/usr/bin/env python3
import json
import os
import pathlib
import tempfile
import urllib.request

base = pathlib.Path("/etc/meet-site")
token = (base / "central-token").read_text().strip()
site = (base / "central-id").read_text().strip()
origin = (base / "central-origin").read_text().strip()
domain = (base / "domain").read_text().strip()
target = base / "central.json"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def fetch_config():
    req = urllib.request.Request(
        origin + "/v1/config",
        headers={"Authorization": "Bearer " + token, "X-Meet-Site": site},
    )
    with urllib.request.build_opener(NoRedirect).open(req, timeout=15) as response:
        config = json.loads(response.read(16385))
    if config.get("id") != site or config.get("domain") != domain:
        raise ValueError("Central config does not belong to this website")
    return config


previous = json.loads(target.read_text()) if target.is_file() else None
settings = fetch_config()
if settings != previous:
    fd, name = tempfile.mkstemp(dir=base, prefix="central.")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            json.dump(settings, file)
        os.chown(name, 0, base.stat().st_gid)
        os.chmod(name, 0o640)
        os.replace(name, target)
    finally:
        pathlib.Path(name).unlink(missing_ok=True)
