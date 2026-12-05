# Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
# https://github.com/Melbourne-University-Motorsports/mur-voir
#
# Use of this source code is governed by a BSD
# license that can be found in the LICENSE file
# at the root directory of this project.

"""Install the verified Lite build on the host that runs its Docker Compose service."""

import fcntl
import hashlib
import json
import re
import shutil
import stat
import subprocess
import tempfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from urllib.request import Request, urlopen
from zipfile import ZipFile

ROOT = Path("/opt/headscale/mur-voir-lite")
SOURCE = "https://melbourne-university-motorsports.github.io/mur-voir"
MOUNT = re.compile(r"^([ \t]*-[ \t]+\./releases/)([\w.+-]+)(:/app:ro[ \t]*)$", re.MULTILINE)
MANIFEST = ".lite-build.json"


def fetch(url):
    return urlopen(Request(url, headers={"Cache-Control": "no-cache"}), timeout=30)


def compose(root, *args):
    subprocess.run(["docker", "compose", *args], cwd=root, check=True)


def start_lite(root):
    compose(root, "up", "-d", "--no-deps", "--wait", "--wait-timeout", "45", "mur-voir-lite")


def is_serving(release):
    health_and_mount = (
        "{{.State.Health.Status}}"
        '{{range .Mounts}}{{if eq .Destination "/app"}} {{.Source}}{{end}}{{end}}'
    )
    result = subprocess.run(
        ["docker", "inspect", "--format", health_and_mount, "mur-voir-lite"],
        check=False,
        capture_output=True,
        text=True,
    )
    return result.returncode == 0 and result.stdout.strip() == f"healthy {release}"


def stage_release(source, manifest, temp, release):
    archive = temp / "lite.zip"
    with fetch(f"{source}/lite-{manifest['commit']}.zip") as response, archive.open("wb") as output:
        shutil.copyfileobj(response, output)
    with archive.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != manifest["sha256"]:
            raise ValueError("Lite ZIP checksum does not match the build manifest")
    staged = temp / "release"
    with ZipFile(archive) as bundle:
        for member in bundle.infolist():
            path = PurePosixPath(member.filename)
            if path.is_absolute() or ".." in path.parts or stat.S_ISLNK(member.external_attr >> 16):
                raise ValueError("Unexpected entry in the Lite ZIP")
        bundle.extractall(staged)
    for name in ("tools/lite-serve/main.mjs", "lite/static/index.html", "lite/static/bundles/main.js"):
        if not (staged / name).is_file():
            raise ValueError(f"Missing {name} in the standalone Lite ZIP")
    (staged / MANIFEST).write_text(json.dumps(manifest) + "\n")
    staged.rename(release)


def deploy(root, source):
    with fetch(f"{source}/manifest.json") as response:
        manifest = json.load(response)
    commit, version, digest, run = (manifest[key] for key in ("commit", "version", "sha256", "run"))
    if (
        not re.fullmatch(r"[a-f0-9]{40}", commit)
        or not re.fullmatch(r"[0-9][a-zA-Z0-9.+-]*", version)
        or not re.fullmatch(r"[a-f0-9]{64}", digest)
        or type(run) is not int
        or run < 1
    ):
        raise ValueError("Invalid Lite build manifest")
    name = f"{version}-{commit[:8]}"
    release = root / "releases" / name
    config = root / "compose.yaml"
    previous_config = config.read_text()
    mounts = list(MOUNT.finditer(previous_config))
    if len(mounts) != 1:
        raise ValueError("Expected one release bind mount in compose.yaml")
    mount = mounts[0]
    current = root / "releases" / mount[2]
    if current == release:
        if not is_serving(release):
            start_lite(root)
        return
    if (current / MANIFEST).is_file() and json.loads((current / MANIFEST).read_text())["run"] >= run:
        return
    rejected = root / ".failed-release"
    if rejected.is_file() and rejected.read_text().strip() == name:
        return

    with tempfile.TemporaryDirectory(prefix=".deploy-", dir=root) as directory:
        temp = Path(directory)
        if not release.exists():
            stage_release(source, manifest, temp, release)
        elif json.loads((release / MANIFEST).read_text()) != manifest:
            raise ValueError(f"Existing release {name} does not match the build manifest")

        # Compose resolves relative paths from the first configuration file.
        with tempfile.NamedTemporaryFile(mode="w", prefix=".compose-", suffix=".yaml", dir=root, delete=False) as file:
            candidate = Path(file.name)
            file.write(previous_config[:mount.start(2)] + name + previous_config[mount.end(2):])
        try:
            compose(root, "-f", candidate, "config", "--quiet")
            if config.read_text() != previous_config:
                raise ValueError("compose.yaml changed while preparing the deployment")
            stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
            backup = root / f"compose.yaml.before-{name}-{stamp}"
            shutil.copy2(config, backup)
            shutil.copymode(config, candidate)
            candidate.replace(config)
            try:
                start_lite(root)
            except (subprocess.CalledProcessError, KeyboardInterrupt):
                restore = temp / "restore.yaml"
                shutil.copy2(backup, restore)
                restore.replace(config)
                rejected.write_text(name + "\n")
                start_lite(root)
                raise
            rejected.unlink(missing_ok=True)
            print(f"Deployed Voir Lite {name}", flush=True)
        finally:
            candidate.unlink(missing_ok=True)


if __name__ == "__main__":
    with (ROOT / ".deploy.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            pass
        else:
            deploy(ROOT, SOURCE)
