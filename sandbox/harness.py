"""Runs inside the container: calls probe() once and prints what it observed as JSON.

With TWO_RAVENS_TRACE set to a side it prints which changed places the probe ran instead. That is a separate run, so
tracing can't influence an observation."""
import contextlib
import inspect
import io
import json
import os
import re
import sys

MAX_TEXT = 4000


def clean(text):
    # Memory addresses change on every run and say nothing about behaviour.
    text = re.sub(r"0x[0-9a-fA-F]{6,}", "0x…", text)
    return text if len(text) <= MAX_TEXT else text[:MAX_TEXT] + f"… ({len(text)} characters)"


def raised(kind, error):
    return {"kind": kind, "type": type(error).__name__, "text": clean(str(error))}


def tracer(side, reached):
    """Notes which changed places run inside functions. Import-time code doesn't count: every probe runs that."""
    with open("/probe/changed.json", encoding="utf-8") as handle:
        places = {}
        for index, place in enumerate(json.load(handle)):
            places.setdefault("/repo/" + place["path"], []).append((index, *place[side]))

    def note(filename, first, last):
        for index, start, count in places[filename]:
            if start <= last and first < start + count:
                reached.add(index)

    def on_line(frame, event, _):
        if event == "line":
            note(frame.f_code.co_filename, frame.f_lineno, frame.f_lineno)
        return on_line

    def on_call(frame, _event, _):
        code = frame.f_code
        if code.co_filename not in places or not code.co_flags & inspect.CO_OPTIMIZED:
            return None
        # Entering a function runs its signature, which can span several lines.
        body = [line for *_, line in code.co_lines() if line and line > code.co_firstlineno]
        note(code.co_filename, code.co_firstlineno, max(code.co_firstlineno, min(body, default=0) - 1))
        return on_line

    return on_call


def observe(trace=None):
    namespace = {"__name__": "two_ravens_probe"}
    try:
        with open("/probe/probe.py", encoding="utf-8") as handle:
            exec(compile(handle.read(), "probe.py", "exec"), namespace)
        probe = namespace["probe"]
    except BaseException as error:
        return raised("load-error", error)
    sys.settrace(trace)
    try:
        return {"kind": "returned", "text": clean(repr(probe()))}
    except BaseException as error:
        return raised("raised", error)
    finally:
        sys.settrace(None)


sys.path[:0] = ["/repo", "/repo/src"]
side = os.environ.get("TWO_RAVENS_TRACE")
reached = set()
trace = tracer(side, reached) if side else None
with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
    result = observe(trace)
if side:
    result = sorted(reached)
sys.stdout.write("\n" + os.environ["TWO_RAVENS_MARK"] + json.dumps(result) + "\n")
