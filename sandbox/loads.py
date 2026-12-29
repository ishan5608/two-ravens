"""Tries to import modules of one version of the project, each in a process of its own, and says what goes wrong.
Prints JSON: {"loads": {module: null or {"type", "text", "missing", "metadata"}}, "missing": [dependencies that couldn't be installed]}"""
import importlib
import importlib.metadata
import json
import os
import select
import signal
import sys
import time

SECONDS = 25


def attempt(name):
    try:
        importlib.import_module(name)
        return None
    except BaseException as error:
        cause, missing, metadata = error, None, False
        for _ in range(10):
            # Some projects catch the first error and raise one with advice. The first one names the module.
            if isinstance(cause, ModuleNotFoundError) and cause.name:
                missing, metadata = cause.name, isinstance(cause, importlib.metadata.PackageNotFoundError)
            cause = cause.__cause__ or cause.__context__
            if cause is None:
                break
        return {"type": type(error).__name__, "text": str(error)[:300], "missing": missing, "metadata": metadata}


def main():
    with open("/job/job.json", encoding="utf-8") as handle:
        job = json.load(handle)
    sys.path[:0] = [os.path.normpath(os.path.join("/repo", root)) for root in job["roots"]]
    out = os.dup(1)
    os.dup2(os.open(os.devnull, os.O_WRONLY), 1)
    os.dup2(1, 2)
    running, loads = [], {}
    for name in job["modules"]:
        read, write = os.pipe()
        pid = os.fork()
        if pid == 0:
            os.close(read)
            answer = json.dumps(attempt(name)).encode()
            os.write(write, answer)
            os._exit(0)
        os.close(write)
        running.append((name, pid, read))
    stop = time.monotonic() + SECONDS
    for name, pid, read in running:
        text = b""
        while select.select([read], [], [], max(0, stop - time.monotonic()))[0]:
            chunk = os.read(read, 65536)
            if not chunk:
                break
            text += chunk
        else:
            os.kill(pid, signal.SIGKILL)
            text = b'{"type": "TimeoutError", "text": "importing it took too long", "missing": null}'
        os.waitpid(pid, 0)
        try:
            loads[name] = json.loads(text)
        except ValueError:
            loads[name] = {"type": "Crash", "text": "importing it crashed the process", "missing": None}
    try:
        with open("/missing.txt", encoding="utf-8") as handle:
            missing = handle.read().split("\n")
    except OSError:
        missing = []
    os.write(out, ("two-ravens:" + json.dumps({"loads": loads, "missing": [line for line in missing if line]})).encode())


main()
