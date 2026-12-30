"""Finds out how to make objects of the changed classes, from the calls in the project's tests, and what can be set on them.
Prints, for each class, inputs for a trial: arguments, the way to a setting, another value for it. The trial itself is written by src/life.ts."""
import ast
import importlib
import json
import os
import signal
import sys

job = json.load(open("/job/job.json", encoding="utf-8"))
sys.path[:0] = [os.path.normpath(os.path.join("/repo", root)) for root in job["roots"]]
MOST = 4  # objects of each class


def examples(name, blocks):
    calls, texts = [], []
    for block in blocks:
        try:
            nodes = list(ast.walk(ast.parse(block)))
        except SyntaxError:
            continue
        for node in nodes:
            if isinstance(node, ast.Call) and node.args and not node.keywords and name == getattr(node.func, "id", getattr(node.func, "attr", None)):
                try:
                    calls.append(tuple(ast.literal_eval(item) for item in node.args))
                except (ValueError, SyntaxError):
                    pass
            if isinstance(node, ast.Constant) and isinstance(node.value, str) and 0 < len(node.value) < 80:
                texts.append((node.value,))
    return list({repr(item): item for item in calls + texts}.values())


def others(value, kind, name):
    """Values a caller might set instead. What an empty plain attribute may hold, nobody knows, so only a real setting that checks its value is tried."""
    if value is None:
        slot = getattr(kind, name, None)
        return [True, False] if (isinstance(slot, property) and slot.fset) or "bool" in str(getattr(kind, "__annotations__", {}).get(name, "")) else []
    if isinstance(value, bool):
        return [not value]
    if isinstance(value, int):
        return [value + 1]
    return [value + "x"] if isinstance(value, str) else []


def settings(thing, package, path=()):
    for name in dir(thing):
        if name.startswith("_"):
            continue
        try:
            value = getattr(thing, name)
        except Exception:
            continue
        for other in others(value, type(thing), name):
            try:
                setattr(thing, name, other)
                setattr(thing, name, value)
            except Exception:
                break
            yield [*path, name], other
        if not path and not callable(value) and type(value).__module__.split(".")[0] == package:
            yield from settings(value, package, (name,))


def look(module, name):
    kind = getattr(importlib.import_module(module), name)
    made = []
    for arguments in examples(name, job["tests"]):
        try:
            made.append((arguments, kind(*arguments)))
        except Exception:
            continue
        if len(made) >= 40:
            break
    # The fullest objects say most, and the first ones are what the tests start with.
    made = sorted(made, key=lambda pair: -len(repr(pair[0])))[:MOST - 1] + made[:1]
    found = {}
    for arguments, thing in made:
        for path, value in [([], None), *settings(thing, module.split(".")[0])]:
            entry = repr((arguments, tuple(path), value))
            found[entry] = entry
    return list(found)[:60]


signal.alarm(20)
real, sys.stdout = sys.stdout, sys.stderr
result = {}
for one in job["classes"]:
    try:
        result[one["name"]] = look(one["from"], one["name"])
    except BaseException as error:
        print(type(error).__name__, error)
        result[one["name"]] = []
real.write(json.dumps(result))
