#!/usr/bin/env python3
"""Apply an authenticated website update using the release key pinned at installation."""
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import tempfile
import time
from urllib.parse import urlsplit

from sync import BASE, APP, central_request, fetch_config, installed_version, opener

DATA = Path("/var/lib/meet-site")
STATUS = BASE / "upgrade-status"
MARKER = DATA / "config/maintenance"
RECOVERY = BASE / "upgrade-recovery"
BUNDLE = "meet-school-linux-amd64.tar.gz"


def run(*args, timeout=90, **kwargs):
    return subprocess.run(args, check=True, timeout=timeout, **kwargs)


def check_idle():
    active = run("mariadb", "-NBe", "SELECT COUNT(*) FROM meet_site.meetings WHERE status='live'",
                 capture_output=True, text=True).stdout.strip()
    return active == "0"


def download(url, target, limit):
    with opener.open(url, timeout=60) as response, target.open("wb") as output:
        while chunk := response.read(1024 * 1024):
            limit -= len(chunk)
            if limit < 0:
                raise ValueError("Release file too large")
            output.write(chunk)


def extract_release(work, update):
    link = urlsplit(update["installUrl"])
    trusted = urlsplit((BASE / "release-origin").read_text().strip())
    if (link.scheme != "https" or link.netloc != trusted.netloc or link.query or link.fragment
            or not link.path.startswith(trusted.path.rstrip("/") + "/") or not link.path.endswith("/install.sh")):
        return None
    root = update["installUrl"].rsplit("/", 1)[0]
    archive = work / "release.tar.gz"
    signature = work / "release.sig"
    download(f"{root}/{BUNDLE}", archive, 1024**3)
    download(f"{root}/{BUNDLE}.sig", signature, 8192)
    run("openssl", "dgst", "-sha256", "-verify", str(BASE / "release.pub"),
        "-signature", str(signature), str(archive), stdout=subprocess.DEVNULL)
    release = work / "release"
    with tarfile.open(archive, "r:gz") as package:
        package.extractall(release, filter="data")
    if (release / "release-version").read_text().strip() != update["version"]:
        return None
    if not (release / "meet").is_file() or not (release / "web" / "index.html").is_file():
        return None
    return release


def healthy(version):
    for _ in range(20):
        try:
            with opener.open("http://127.0.0.1:18080/api/health", timeout=3) as response:
                result = json.loads(response.read(2048))
            if result.get("status") == "ok" and result.get("commit") == version:
                return True
        except OSError:
            pass
        time.sleep(2)
    return False


def upgrade(release, work, version):
    if MARKER.exists() or not check_idle():
        return "busy"
    MARKER.touch(mode=0o600, exist_ok=False)
    owner = (DATA / "config").stat()
    os.chown(MARKER, owner.st_uid, owner.st_gid)
    switched = False
    stopped = False
    old_web = work / "old-web"
    old_binary = work / "old-meet"
    try:
        if not check_idle():
            return "busy"
        archive = DATA / "pre-upgrade.sql.tmp"
        with archive.open("wb") as output:
            run("mariadb-dump", "--single-transaction", "--quick", "--databases", "meet_site", stdout=output, timeout=900)
        archive.replace(DATA / "pre-upgrade.sql")
        run("systemctl", "stop", "meet-site")
        stopped = True
        (APP / "meet").rename(old_binary)
        try:
            (APP / "web").rename(old_web)
        except OSError:
            old_binary.rename(APP / "meet")
            raise
        switched = True
        (release / "meet").chmod(0o755)
        (release / "meet").rename(APP / "meet")
        (release / "web").rename(APP / "web")
        run("systemctl", "start", "meet-site")
        if not healthy(version):
            raise RuntimeError("Website did not pass the health check")
        version_file = BASE / "release-version.tmp"
        version_file.write_text(version + "\n")
        version_file.replace(BASE / "release-version")
        return None
    except Exception:
        try:
            if switched:
                run("systemctl", "stop", "meet-site")
                (APP / "meet").unlink(missing_ok=True)
                if (APP / "web").exists():
                    shutil.rmtree(APP / "web")
                old_binary.rename(APP / "meet")
                old_web.rename(APP / "web")
            if stopped:
                run("systemctl", "start", "meet-site")
        except Exception:
            RECOVERY.write_text(str(work) + "\n")
            raise
        return "failed"
    finally:
        MARKER.unlink(missing_ok=True)


def main():
    os.umask(0o077)
    with open("/run/lock/meet-site-install", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if RECOVERY.exists():
            raise RuntimeError("Restore the previous release before retrying the upgrade")
        update = fetch_config().get("update")
        if not update or not re.fullmatch("[a-f0-9]{40}", update.get("version", "")):
            return
        version = installed_version()
        if version == update["version"]:
            return
        # Staging under /opt keeps the atomic renames on the same filesystem.
        work = Path(tempfile.mkdtemp(prefix=".upgrade-", dir=APP))
        try:
            try:
                release = extract_release(work, update)
                problem = upgrade(release, work, update["version"]) if release else "release"
            except Exception:
                problem = "failed"
        finally:
            if not RECOVERY.exists():
                shutil.rmtree(work)
        if problem:
            STATUS.write_text(json.dumps({"target": update["version"], "error": problem, "time": int(time.time())}))
        else:
            STATUS.unlink(missing_ok=True)
        report = {"version": installed_version()}
        if problem:
            report["updateError"] = problem
        if report["version"]:
            central_request("/v1/client-status", report)


if __name__ == "__main__":
    main()
