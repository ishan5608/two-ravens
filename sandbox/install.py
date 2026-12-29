"""Runs in a container with a network and prepares a Python environment in the volume /packages, which the sandboxes later
see read-only. Only ready-made wheels: building a package would run its code. What can't be installed is left out.
Arguments: the environment's name, then the requirements. Prints JSON: {"missing": [...]}"""
import fcntl
import json
import os
import re
import shutil
import subprocess
import sys
import time

STOP = time.monotonic() + 240
UV = "/packages/uv/bin/uv"
NAME = r"([A-Za-z0-9][A-Za-z0-9._-]*)"
BLAME = [rf"{NAME}(?:\[[^\]]*\])?(?:[<>=!~][^ ]*)? has no (?:usable )?wheels", rf"because {NAME} was not found", rf"there (?:is|are) no versions? of {NAME}", rf"only {NAME}(?:\[[^\]]*\])?[<>=!~][^ ]* (?:is|are) available", rf"you require {NAME}"]

name, asked = sys.argv[1], sys.argv[2:]
home, done = f"/packages/env/{name}", f"/packages/env/{name}/two-ravens.json"
os.makedirs("/packages/env", exist_ok=True)
os.nice(10)  # the person at this computer comes first


def locked(path):
    handle = open(path, "w")
    fcntl.flock(handle, fcntl.LOCK_EX)  # another review may prepare the same environment right now
    return handle


def add(lines, *more):
    """Nothing if it worked, else what uv says."""
    # torch comes without its gigabytes of GPU libraries.
    command = [UV, "pip", "install", "-q", "--python", f"{home}/bin/python", "--cache-dir", "/packages/cache", "--no-progress", "--only-binary", ":all:", "--torch-backend", "cpu", *more, *lines]
    try:
        run = subprocess.run(command, capture_output=True, text=True, timeout=max(5, STOP - time.monotonic()))
    except subprocess.TimeoutExpired:
        return "out of time"
    return "" if run.returncode == 0 else run.stderr or "failed"


def name_of(line):
    return re.sub(r"[-_.]+", "-", re.match(r"[A-Za-z0-9._-]*", line.strip()).group()).lower()


def install():
    # An older pull request fits the packages of its time better than today's.
    before = os.environ.get("TWO_RAVENS_BEFORE")
    if before and asked and not add(asked, "--exclude-newer", before):
        return []
    wanted = {line: line for line in asked}  # what was asked for, and what is tried now
    missing = []
    while wanted and time.monotonic() < STOP:
        error = " ".join(add(list(wanted.values())).split())
        if not error:
            return missing
        guilty = None
        for pattern in BLAME:
            blamed = {name_of(item) for item in re.findall(pattern, error, re.I)}
            guilty = next((line for line in wanted if name_of(line) in blamed), None)
            if guilty:
                break
        if not guilty:
            # It doesn't say which one, so one at a time.
            return missing + [line for line, now in wanted.items() if add([now]) and add([name_of(line)])]
        if wanted[guilty] != name_of(guilty):
            wanted[guilty] = name_of(guilty)  # another version is better than none
        else:
            missing.append(guilty)
            del wanted[guilty]
    return missing + list(wanted)


with locked("/packages/uv.lock"):
    if not os.path.exists(UV):
        shutil.rmtree("/packages/uv", ignore_errors=True)
        subprocess.run([sys.executable, "-m", "pip", "install", "-q", "--no-cache-dir", "--disable-pip-version-check", "--root-user-action", "ignore", "--only-binary", ":all:", "--target", "/packages/uv", "uv"], check=True, stdout=sys.stderr)
with locked(f"/packages/env/{name}.lock"):
    if not os.path.exists(done):
        shutil.rmtree(home, ignore_errors=True)
        subprocess.run([UV, "venv", "-q", "--python", sys.executable, home], check=True, stdout=sys.stderr)
        missing = install()
        # The sandboxes can't write, so without this they would compile every package again at each start.
        try:
            subprocess.run([f"{home}/bin/python", "-m", "compileall", "-q", "-j", "4", f"{home}/lib"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=90)
        except subprocess.TimeoutExpired:
            pass  # only slower
        with open(done + ".tmp", "w", encoding="utf-8") as handle:
            json.dump({"missing": missing}, handle)
        os.rename(done + ".tmp", done)
with open(done, encoding="utf-8") as handle:
    print(handle.read())
