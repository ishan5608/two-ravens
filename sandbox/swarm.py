"""Runs inside the container. Tries many inputs against ONE version of the project and prints what each one did.

A trial is a small Python module with INPUTS (a list of inputs) and run(x) (one use of the project's public API).
Every input runs in its own forked process, so nothing leaks from one to the next and a hang or crash stops only itself.
More inputs are made from the given ones by changing one thing at a time. Both versions get exactly the same inputs."""
import ast
import builtins
import collections
import copy
import datetime
import enum
import inspect
import io
import json
import math
import os
import random
import re
import select
import shutil
import signal
import sys
import tempfile
import time
import types
import warnings

MAX_TEXT = 1500
INPUT_SECONDS = 2.0
LOAD_SECONDS = 12.0
FLIGHT_SECONDS = 40.0  # for all trials together
LATEST_SECONDS = 82.0  # when a library is slow, trials with few inputs get up to twice their time, but never beyond this
FEW = 80
SLOW = 0.25


# ---------- the same world for both versions ----------
def same_world(folder):
    """Random numbers, ids and names of temporary files come out the same on both versions. Otherwise every result that
    shows one looks like a difference, and a real difference can hide behind it."""
    dice = random.Random(11)
    seed = random.Random.seed
    random.Random.seed = lambda self, a=None, version=2: seed(self, 11 if a is None else a, version)
    random.seed = random._inst.seed
    random.seed(11)
    os.urandom = random._urandom = dice.randbytes
    tempfile._name_sequence = iter(lambda: "".join(dice.choices("abcdefghijklmnopqrstuvwxyz", k=8)), None)
    if "numpy.random" in sys.modules:
        sys.modules["numpy.random"].seed(11)
    os.makedirs(folder, exist_ok=True)
    os.chdir(folder)
    tempfile.tempdir = folder
    os.environ.update(TMPDIR=folder, HOME=folder)


STARTED = time.time()


def timeless(text):
    """Moments close to now become "now": the two versions never run at exactly the same time."""
    def day(match):
        try:
            near = abs((datetime.date(*map(int, match.groups()[:3])) - datetime.date.fromtimestamp(STARTED)).days) <= 1
        except ValueError:
            near = False
        return "<now>" if near else match.group()

    def second(match):
        value = float(match.group())
        return "<now>" if abs((value / 1000 if value > 1e11 else value) - STARTED) < 86400 else match.group()

    text = re.sub(r"datetime\.datetime\((\d{4}), (\d+), (\d+)(?:, \d+)*(?:, tzinfo=[^()]*(?:\([^()]*\))?)?\)", day, text)
    text = re.sub(r"\b(\d{4})-(\d\d)-(\d\d)[T ]\d\d:\d\d(?::\d\d(?:[.,]\d+)?)?(?:Z|[+-]\d\d:?\d\d)?", day, text)
    return re.sub(r"(?<![\w.])1[5-9]\d{8}(?:\d{3})?(?:\.\d+)?(?![\w])", second, text)


# ---------- showing values ----------
def clean(text):
    # Memory addresses change on every run and say nothing about behaviour.
    text = timeless(re.sub(r"\b0x[0-9a-fA-F]{6,}", "0x…", text))
    return text if len(text) <= MAX_TEXT else text[:MAX_TEXT] + f"… ({len(text)} characters)"


def is_iterator(value):
    try:
        return hasattr(value, "__next__") and iter(value) is value
    except BaseException:
        return False


def show(value, depth=0, seen=(), read=True):
    """Text that is equal for equal behaviour: no addresses, sets in a fixed order, iterators read to the end.

    With read=False iterators are only named: showing an input must not use it up."""
    kind = type(value)
    if value is None or kind in (bool, int, float, complex, str, bytes):
        text = repr(value)
        return text if len(text) <= 3000 else text[:3000] + f"… ({len(text)} characters)"
    if id(value) in seen or depth > 5:
        return "…"
    seen = (*seen, id(value))
    deeper = lambda item: show(item, depth + 1, seen, read)
    name = kind.__name__
    if kind in (list, tuple, collections.deque):
        items = [deeper(item) for item in list(value)[:200]] + (["…"] if len(value) > 200 else [])
        inner = ", ".join(items)
        return f"[{inner}]" if kind is list else (f"({inner}{',' if len(items) == 1 else ''})" if kind is tuple else f"deque([{inner}])")
    if kind in (set, frozenset):
        return (name if kind is frozenset else "") + "{" + ", ".join(sorted(map(deeper, value))) + "}" if value else f"{name}()"
    if isinstance(value, dict):
        inner = ", ".join(f"{deeper(key)}: {deeper(item)}" for key, item in list(value.items())[:200])
        return "{" + inner + "}" if kind is dict else f"{name}({{{inner}}})"
    if isinstance(value, enum.Enum):
        return str(kind.__name__) + "." + value.name
    if isinstance(value, type):
        return f"<class {value.__module__}.{value.__qualname__}>"
    if isinstance(value, (types.FunctionType, types.BuiltinFunctionType, types.MethodType, types.ModuleType)):
        return f"<{name} {getattr(value, '__qualname__', getattr(value, '__name__', '?'))}>"
    if isinstance(value, BaseException):
        return f"{name}({', '.join(map(deeper, value.args))})"
    if is_iterator(value) and not read:
        return repr(value) if isinstance(value, OneShot) else f"<{name}>"
    if is_iterator(value):
        items = []
        try:
            for item in value:
                items.append(deeper(item))
                if len(items) == 200:
                    items.append("…")
                    break
        except Exception as error:
            items.append(f"then {type(error).__name__}: {error}")
        return f"iterator[{', '.join(items)}]"
    if kind.__repr__ is not object.__repr__:
        try:
            return clean(repr(value))
        except Exception as error:
            return f"<{name}, repr raises {type(error).__name__}>"
    fields = {key: item for key, item in getattr(value, "__dict__", {}).items() if not key.startswith("_")}
    return f"<{name} {deeper(fields)}>" if fields else f"<{name}>"


def origins_of(code, given):
    """
    The code that made each part of the given inputs, by the part's id: its own words where INPUTS is a plain list, else
    its place in INPUTS. An object's repr isn't enough: Optional(str, default=99) of voluptuous prints as <class 'str'>.
    """
    found = {}

    def walk(node, value):
        if isinstance(node, (ast.List, ast.Tuple)) and type(value) is (list if isinstance(node, ast.List) else tuple) and len(node.elts) == len(value) and not any(isinstance(item, ast.Starred) for item in node.elts):
            for part, item in zip(node.elts, value):
                walk(part, item)
        elif isinstance(node, ast.Dict) and type(value) is dict and len(node.keys) == len(value) and None not in node.keys:
            for key, item, (real_key, real_item) in zip(node.keys, node.values, value.items()):
                walk(key, real_key)
                walk(item, real_item)
        else:
            found.setdefault(id(value), f"({ast.unparse(node)})" if isinstance(node, (ast.Lambda, ast.IfExp, ast.BoolOp, ast.BinOp, ast.Compare, ast.UnaryOp)) else ast.unparse(node))

    tree = ast.parse(code)
    made = [node for node in tree.body if isinstance(node, ast.Assign) and any(isinstance(target, ast.Name) and target.id == "INPUTS" for target in node.targets)]
    if len(made) != 1:
        return found
    if isinstance(made[0].value, (ast.List, ast.Tuple)):
        if len(made[0].value.elts) == len(given):
            for node, item in zip(made[0].value.elts, given):
                walk(node, item)
    for i, item in enumerate(given):
        for path, part in spots(item):
            if all(isinstance(step, int) or type(step) is str for step in path):
                found.setdefault(id(part), f"INPUTS[{i}]" + "".join(f"[{step!r}]" for step in path))
    return found


def source(value, names, depth=0, origins={}):
    """
    Python code that makes this value again, or None. `names` are the functions and classes the trial defines, `origins`
    the code that made other objects. What this returns is run again on both versions before anybody sees it.
    """
    kind = type(value)
    deeper = lambda item: source(item, names, depth + 1, origins)
    if value is None or kind in (bool, int, str, bytes, bytearray, complex, range):
        return repr(value)
    if kind is float:
        return repr(value) if math.isfinite(value) else f'float("{value}")'
    if depth > 6:
        return None
    if kind in (list, tuple, set, frozenset):
        items = [deeper(item) for item in value]
        if None in items:
            return None
        if kind is list:
            return f"[{', '.join(items)}]"
        if kind is tuple:
            return f"({', '.join(items)}{',' if len(items) == 1 else ''})"
        return f"{kind.__name__}([{', '.join(sorted(items))}])"
    if kind is dict:
        items = [(deeper(key), deeper(item)) for key, item in value.items()]
        return None if any(None in item for item in items) else "{" + ", ".join(f"{key}: {item}" for key, item in items) + "}"
    if kind is OneShot:
        items = deeper(value.items)
        return items and f"iter({items})"
    if kind is TextSubclass:
        return f'type("Text", (str,), {{}})({str.__repr__(value)})'
    if kind is ShownText:
        return f'type("Shown", (str,), {{"__str__": lambda self: "shown"}})({str.__repr__(value)})'
    name = getattr(value, "__name__", None)
    if isinstance(name, str) and name.isidentifier() and (names.get(name) is value or getattr(builtins, name, None) is value):
        return name
    return origins.get(id(value))


# ---------- making more inputs ----------
class TextSubclass(str):
    """A str subclass, as enums and some libraries use."""
    def __repr__(self):
        return f"TextSubclass({str.__repr__(self)})"


class ShownText(str):
    """A str whose str() is something else, as with a (str, Enum) member or a label class."""
    def __str__(self):
        return "shown"
    def __repr__(self):
        return f"ShownText({str.__repr__(self)})"


class OneShot:
    """Can be looped over once, like an open file or a generator."""
    def __init__(self, items):
        self.items = list(items)
        self.left = iter(self.items)
    def __iter__(self):
        return self
    def __next__(self):
        return next(self.left)
    def __repr__(self):
        return f"OneShot({self.items!r})"


def spots(value, path=()):
    """Every place in nested lists, tuples and dicts, outermost first."""
    queue = collections.deque([(path, value)])
    while queue:
        where, item = queue.popleft()
        yield where, item
        if type(item) in (list, tuple):
            queue.extend(((*where, i), child) for i, child in enumerate(item[:12]))
        elif type(item) is dict:
            queue.extend(((*where, key), child) for key, child in list(item.items())[:12])


def put(value, path, new):
    if not path:
        return new
    head, rest = path[0], path[1:]
    if type(value) is dict:
        return {key: put(item, rest, new) if key is head or key == head else item for key, item in value.items()}
    items = [put(item, rest, new) if i == head else item for i, item in enumerate(value)]
    return tuple(items) if type(value) is tuple else items


SIGNS = ("-", "*", "&", "!", "~", "+", "not ")
TOKEN = re.compile(r"\w+|\s+|[^\w\s]")


def text_changes(text, words, dice):
    parts = TOKEN.findall(text)
    yield text.upper()
    yield text.lower()
    yield ""
    yield TextSubclass(text)
    yield ShownText(text)
    for word in dice.sample(words, min(len(words), 6)):
        at = dice.randrange(len(parts) + 1)
        yield "".join(parts[:at] + [word] + parts[at:])
    if parts:
        at = dice.randrange(len(parts))
        yield "".join(parts[:at] + parts[at + 1:])
        yield "".join(parts[:at] + [parts[at]] + parts[at:])
        for word in dice.sample(words, min(len(words), 6)):
            at = dice.randrange(len(parts))
            yield "".join(parts[:at] + [word] + parts[at + 1:])
        at = dice.randrange(len(parts))
        yield "".join(parts[:at] + [parts[at].swapcase()] + parts[at + 1:])
        # A sign in front of a word is another construct in most languages: -1, *p, &x, !done, not x.
        names = [i for i, part in enumerate(parts) if part[0].isalnum()]
        for sign in dice.sample(SIGNS, 3) if names else ():
            at = dice.choice(names)
            yield "".join(parts[:at] + [sign] + parts[at:])
    yield text + text
    yield " " + text + "\n"
    yield text.replace(" ", "  ") if " " in text else text + " "
    yield text.replace(" ", "\n") if " " in text else text + "\n"
    yield "é" + text
    yield text.encode()


def changes(item, words, numbers, dice):
    """Other values a caller could pass in the place of this one, the most different first."""
    kind = type(item)
    yield None
    if kind is bool:
        yield not item
        yield int(item)
    elif kind is int:
        yield from (0, 1, -1, item + 1, item - 1, -item, item * 2, float(item), str(item), 10 ** 6, 2 ** 64, True)
        yield from numbers
    elif kind is float:
        yield from (0.0, -0.0, -item, item + 1, int(item) if math.isfinite(item) else 0, float("nan"), float("inf"), str(item))
        yield from numbers
    elif kind is str:
        yield from text_changes(item, words, dice)
    elif kind is bytes:
        yield from (b"", item + item, item.decode("latin-1"), bytearray(item))
    elif kind in (list, tuple):
        yield kind()
        yield item[:1]
        yield kind(reversed(item))
        yield item + item
        if item:
            yield item + kind([item[0]])
            yield item[1:]
            yield item[:-1]
        yield item + kind([None])
        yield tuple(item) if kind is list else list(item)
        yield OneShot(item)
        if 0 < len(item) <= 20:
            yield item * 40
    elif kind is dict:
        yield {}
        yield dict(reversed(list(item.items())))
        for key in list(item)[:4]:
            yield {other: value for other, value in item.items() if other is not key}
        yield {**item, "extra": 1}
    elif kind in (set, frozenset):
        yield kind()
        yield list(item)
    elif callable(item):
        return
    elif item is None:
        yield from (0, 1, "", "a", [], {}, True, False)


def vary(inputs, limit, words, numbers, dice):
    """One change at a time, taking turns between places, so that no single place uses up the budget."""
    turns, made, known = [], [], {safe_repr(item) for item in inputs}
    for item in inputs:
        for path, part in spots(item):
            turns.append((item, path, changes(part, words, numbers, dice)))
    dice.shuffle(turns)
    while turns and len(made) < limit:
        for turn in list(turns):
            item, path, options = turn
            try:
                new = put(item, path, next(options))
                text = safe_repr(new)
            except StopIteration:
                turns.remove(turn)
                continue
            except Exception:
                continue
            if text not in known:
                known.add(text)
                made.append(new)
                if len(made) >= limit:
                    break
    return made


def smaller(value):
    """Simpler versions of an input, each one step away: something left out, or replaced by a plainer value."""
    for path, part in spots(value):
        kind = type(part)
        options = []
        if kind in (list, tuple) and part:
            options = [part[:len(part) // 2], part[len(part) // 2:]] + [part[:i] + part[i + 1:] for i in range(min(len(part), 12))]
        elif kind is dict and part:
            options = [{other: item for other, item in part.items() if other is not key} for key in list(part)[:12]]
        elif kind is str and part:
            pieces = TOKEN.findall(part)
            options = [part[:len(part) // 2], part[len(part) // 2:]] + ["".join(pieces[:i] + pieces[i + 1:]) for i in range(min(len(pieces), 40))]
            options += [part[:i] + part[i + 1:] for i in range(min(len(part), 12))] + ["a" * len(part)]
        elif kind is bytes and part:
            options = [part[:len(part) // 2], part[len(part) // 2:]]
        elif kind is int and part not in (0, 1):
            options = [0, 1, part // 2, part - 1]
        elif kind is float and part not in (0.0, 1.0):
            options = [0.0, 1.0]
        elif kind is OneShot and part.items:
            options = [OneShot(part.items[:len(part.items) // 2]), OneShot(part.items[1:])]
        for option in options:
            yield put(value, path, option)


def safe_repr(value):
    try:
        return clean(show(value, read=False))
    except BaseException as error:
        return f"<{type(value).__name__}, repr raises {type(error).__name__}>"


# ---------- running ----------
class LetErrorsOut(ast.NodeTransformer):
    """Takes try/except apart: an exception is a result, and a trial that catches it would hide what a caller sees."""
    changed = False

    def visit_Try(self, node):
        self.generic_visit(node)
        if not node.handlers:
            return node
        self.changed = True
        return [*node.body, *node.orelse, *node.finalbody]


def forgotten(tree):
    """Modules of the standard library that a trial uses by name and never imports, such as itertools."""
    bound = {alias.asname or alias.name.split(".")[0] for node in ast.walk(tree) if isinstance(node, (ast.Import, ast.ImportFrom)) for alias in node.names}
    bound |= {node.id for node in ast.walk(tree) if isinstance(node, ast.Name) and not isinstance(node.ctx, ast.Load)}
    bound |= {node.arg for node in ast.walk(tree) if isinstance(node, ast.arg)}
    bound |= {node.name for node in ast.walk(tree) if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))}
    used = {node.value.id for node in ast.walk(tree) if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name)}
    return sorted((used - bound) & set(sys.stdlib_module_names))


def tidy(code):
    tree = LetErrorsOut()
    new = tree.visit(ast.parse(code))
    missing = forgotten(new)
    if missing:
        new.body.insert(0, ast.Import(names=[ast.alias(name=name) for name in missing]))
    return ast.unparse(ast.fix_missing_locations(new)) if tree.changed or missing else None


def offers(error):
    """What there is instead of a name that can't be imported or read from a module of the library."""
    thing = sys.modules.get(getattr(error, "name", None) or "") if isinstance(error, ImportError) else getattr(error, "obj", None)
    if isinstance(thing, types.ModuleType):
        title = thing.__name__
    elif thing is not None and type(thing).__module__ != "builtins":
        title = (thing if isinstance(thing, type) else type(thing)).__name__
    else:
        return ""
    names = [name for name in dir(thing) if not name.startswith("_")]
    return f". {title} offers: {', '.join(names[:60])}" if names else ""


def replaced_part(code, namespace):
    """The function, class or module of the library that a trial swaps for its own. No caller does that. Setting an option is fine."""
    ours = lambda thing: str(getattr(sys.modules.get(thing.__name__ if isinstance(thing, types.ModuleType) else getattr(thing, "__module__", "")), "__file__", None) or "").startswith("/repo/")

    def resolve(node):
        if isinstance(node, ast.Name):
            return namespace.get(node.id)
        return getattr(resolve(node.value), node.attr, None) if isinstance(node, ast.Attribute) else None

    def taken(owner, name):
        return isinstance(owner, (types.ModuleType, type)) and ours(owner) and isinstance(getattr(owner, name, None), (types.ModuleType, type, types.FunctionType, types.BuiltinFunctionType))

    for node in ast.walk(ast.parse(code)):
        targets = node.targets if isinstance(node, ast.Assign) else []
        for target in targets:
            if isinstance(target, ast.Attribute) and taken(resolve(target.value), target.attr):
                return ast.unparse(target)
        if isinstance(node, ast.Call) and len(node.args) >= 1:
            name = node.func.attr if isinstance(node.func, ast.Attribute) else getattr(node.func, "id", "")
            words = [item.value if isinstance(item, ast.Constant) else None for item in node.args]
            if (name == "setattr" or (name == "object" and "patch" in ast.unparse(node.func))) and len(words) > 1 and isinstance(words[1], str) and taken(resolve(node.args[0]), words[1]):
                return f"{ast.unparse(node.args[0])}.{words[1]}"
            if name == "patch" and isinstance(words[0], str) and "." in words[0]:
                owner, _, part = words[0].rpartition(".")
                if owner in sys.modules and taken(sys.modules[owner], part):
                    return words[0]
    return None


def tracer(places, reached):
    """Notes which changed places run inside functions. Import-time code doesn't count: every trial runs that."""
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
        body = [line for *_, line in code.co_lines() if line and line > code.co_firstlineno]
        note(code.co_filename, code.co_firstlineno, max(code.co_firstlineno, min(body, default=0) - 1))
        return on_line

    return on_call


def attempt(run, item, places, home, folder, files=()):
    """What one input does, in a folder of its own. The result is read to the end inside the trace, so lazy code runs too."""
    same_world(folder)
    for name in files:  # what the trial made while it was loaded
        source_path = os.path.join(home, name)
        (shutil.copytree if os.path.isdir(source_path) else shutil.copy2)(source_path, os.path.join(folder, name))
    before, reached, out = safe_repr(item), set(), io.StringIO()
    result, hint = {}, ""
    sys.stdout = sys.stderr = out
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        sys.settrace(tracer(places, reached) if places else None)
        try:
            result = {"kind": "returned", "text": clean(show(run(item)))}
        except BaseException as error:
            sys.settrace(None)
            result = {"kind": "raised", "type": type(error).__name__, "text": clean(str(error))}
            hint = offers(error) if isinstance(error, (AttributeError, ImportError)) else ""
        finally:
            sys.settrace(None)
    if out.getvalue():
        result["printed"] = clean(out.getvalue())
    if caught:
        result["warned"] = sorted({type_name.category.__name__ for type_name in caught})
    after = safe_repr(item)
    if after != before and not is_iterator(item):
        result["argument"] = after
    return result, sorted(reached), clean(hint)


def warm_up(run, item, home, files):
    """Runs one harmless input in this process, so that the processes made from it have the library's tables already."""
    streams, folder = (sys.stdout, sys.stderr), os.path.join(home, "warm")
    signal.setitimer(signal.ITIMER_REAL, 8)
    try:
        attempt(run, copy.deepcopy(item), {}, home, folder, files)
    except BaseException:
        pass
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        sys.stdout, sys.stderr = streams
        same_world(home)
        shutil.rmtree(folder, ignore_errors=True)


def script_for(code, x):
    """The trial as a short script for one input: only what this input needs, with print() instead of return."""
    tree = ast.parse(code)
    run = next(node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == "run")
    needed = any(isinstance(node, ast.Name) and node.id == "INPUTS" for node in ast.walk(ast.parse(x, mode="eval")))
    rest = [node for node in tree.body if node is not run and (needed or not (isinstance(node, ast.Assign) and any(isinstance(target, ast.Name) and target.id == "INPUTS" for target in node.targets)))]
    returns = [node for node in ast.walk(run) if isinstance(node, ast.Return)]
    argument = run.args.args[0].arg if run.args.args else "x"
    last = run.body[-1]
    if len(returns) == 1 and returns[0] is last and last.value is not None:
        body = list(run.body[:-1])
        used = [node for step in run.body for node in ast.walk(step) if isinstance(node, ast.Name) and node.id == argument]
        given = ast.parse(x, mode="eval").body
        first = body[0] if body else None
        if first is not None and len(used) == 1 and isinstance(first, ast.Assign) and first.value is used[0]:
            first.value = given  # "a, b = x" becomes "a, b = (1, 2)"
        elif used:
            body.insert(0, ast.Assign(targets=[ast.Name(argument, ast.Store())], value=given))
        body.append(ast.Expr(ast.Call(ast.Name("print", ast.Load()), [last.value], [])))
    else:
        body = [run, ast.parse(f"print(run({x}))").body[0]]
    steps = [*rest, *body]
    while True:
        # Drop imports, functions and constants that nothing uses any more.
        names = {node.id for step in steps for node in ast.walk(step) if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load)}
        left = []
        for step in steps:
            if isinstance(step, (ast.Import, ast.ImportFrom)):
                step.names = [alias for alias in step.names if alias.name == "*" or (alias.asname or alias.name).split(".")[0] in names]
                if not step.names:
                    continue
            elif step in rest and isinstance(step, (ast.FunctionDef, ast.ClassDef)) and step.name not in names:
                continue
            elif step in rest and isinstance(step, ast.Assign) and all(isinstance(target, ast.Name) and target.id not in names for target in step.targets):
                continue
            left.append(step)
        if len(left) == len(steps):
            break
        steps = left
    return "\n".join(ast.unparse(ast.fix_missing_locations(step)) for step in steps)


def forked(work, seconds):
    """Runs work() in a child process and returns its JSON answer, or how the child ended."""
    read, write = os.pipe()
    pid = os.fork()
    if pid == 0:
        code = 1
        try:
            os.close(read)
            data = json.dumps(work()).encode()
            while data:
                data = data[os.write(write, data):]
            code = 0
        except BaseException:
            pass
        finally:
            os._exit(code)
    os.close(write)
    chunks, deadline = [], time.monotonic() + seconds
    timed_out = False
    while True:
        left = deadline - time.monotonic()
        if left <= 0 or not select.select([read], [], [], left)[0]:
            timed_out = True
            break
        chunk = os.read(read, 65536)
        if not chunk:
            break
        chunks.append(chunk)
    os.close(read)
    if timed_out:
        os.kill(pid, signal.SIGKILL)
    _, status = os.waitpid(pid, 0)
    if timed_out:
        return {"kind": "timeout"}
    try:
        return json.loads(b"".join(chunks))
    except ValueError:
        return {"kind": "crashed", "signal": os.WTERMSIG(status) if os.WIFSIGNALED(status) else 0}


def script(spec, emit):
    """Makes a trial into a short script for one input, and runs it the way a person would."""
    code = script_for(spec["code"], spec["script"])

    def run(_):
        exec(compile(code, "example.py", "exec"), {"__name__": "__main__"})

    emit({"trial": spec["id"], "load": {"kind": "ok"}, "given": 1, "total": 1, "code": code})
    started = time.monotonic()
    answer = forked(lambda: attempt(run, 0, {}, "/tmp", f"/tmp/example{spec['id']}"), 10)
    emit({"trial": spec["id"], "input": 0, "origin": "given", "x": spec["script"], "outcome": answer[0] if isinstance(answer, list) else answer, "places": [], "ms": round((time.monotonic() - started) * 1000)})


def trial(job, spec, emit):
    """Loads one trial, then runs its inputs. Called in a process of its own."""
    if spec.get("script") is not None:
        return script(spec, emit)
    places = {}
    for index, path, start, count in job["places"]:
        places.setdefault("/repo/" + path, []).append((index, start, count))
    home = f"/tmp/trial{spec['id']}"
    same_world(home)
    signal.signal(signal.SIGALRM, lambda *_: (_ for _ in ()).throw(TimeoutError("loading took too long")))
    signal.setitimer(signal.ITIMER_REAL, LOAD_SECONDS)
    namespace = {"__name__": "two_ravens_trial", "TextSubclass": TextSubclass, "ShownText": ShownText, "OneShot": OneShot}
    real_out, sys.stdout = sys.stdout, io.StringIO()
    try:
        code = tidy(spec["code"])
        exec(compile(code or spec["code"], "trial.py", "exec"), namespace)
        run, given = namespace["run"], namespace["INPUTS"]
        given = list(given() if callable(given) else given)[:300]
        part = replaced_part(spec["code"], namespace)
        if part:
            raise PermissionError(f"it replaces {part}, a part of the library, and no caller does that. Pass such things in through the public API, or leave them out")
    except BaseException as error:
        emit({"trial": spec["id"], "load": {"kind": "load-error", "type": type(error).__name__, "text": clean(str(error)) + offers(error)}})
        return
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        sys.stdout = real_out
    try:
        origins = origins_of(code or spec["code"], given) if isinstance(namespace.get("INPUTS"), (list, tuple)) else {}
    except Exception:
        origins = {}
    explicit = spec.get("explicit")
    if explicit is not None:
        inputs = [(None, "given", eval(text, namespace)) for text in explicit]
        inputs = [(i, origin, item) for i, (_, origin, item) in enumerate(inputs)]
    else:
        # Copies, so that making new inputs can't use up the given ones.
        dice = random.Random(7)
        extra = vary([item for item in given if not is_iterator(item)], job.get("vary", 0), job.get("words", []), job.get("numbers", []), dice)
        inputs = [(i, "given", item) for i, item in enumerate(given)] + [(len(given) + i, "varied", item) for i, item in enumerate(extra)]
        steps = spec.get("shrink")
        if steps is not None:
            # An input is named by where it started and which simpler version was taken at each step.
            current = next(item for index, _, item in inputs if index == steps[0])
            for step in steps[1:]:
                current = next(item for i, item in enumerate(smaller(current)) if i == step)
            inputs = [(i, "smaller", item) for i, item in enumerate(smaller(current)) if i < 90]
        chosen = spec.get("only")
        if chosen is not None:
            chosen = set(chosen)
            inputs = [entry for entry in inputs if entry[0] in chosen]
    emit({"trial": spec["id"], "load": {"kind": "ok"}, "given": len(given), "total": len(inputs), **({"code": code} if code else {})})
    files = os.listdir(home)
    share = spec.get("share") or FLIGHT_SECONDS * job.get("parallel", 4) / max(len(job["trials"]), job.get("parallel", 4))
    begun = time.monotonic()
    warm = False
    for done, (index, origin, item) in enumerate(inputs):
        now = time.monotonic()
        if now > begun + share and (done >= FEW or now > begun + 2 * share or now > job.get("latest", math.inf)):
            emit({"trial": spec["id"], "cut": index})
            break
        plain = source(item, namespace, origins=origins)
        if plain is not None and len(plain) > MAX_TEXT:
            plain = None
        text = plain if plain is not None else safe_repr(item)
        # A place in INPUTS says nothing to a reader, so what it prints as comes along.
        looks = safe_repr(item) if plain is not None and "INPUTS[" in plain else None
        started = time.monotonic()
        folder = os.path.join(home, f"input{index}")
        answer = forked(lambda: attempt(run, item, places, home, folder, files), spec.get("seconds", INPUT_SECONDS))
        shutil.rmtree(folder, ignore_errors=True)
        outcome, reached, hint = answer if isinstance(answer, list) else (answer, [], "")
        took = time.monotonic() - started
        emit({"trial": spec["id"], "input": index, "origin": origin, "x": text, "plain": plain is not None, **({"looks": looks} if looks else {}), "outcome": outcome, "places": reached, "ms": round(took * 1000), **({"hint": hint} if hint else {})})
        if not warm and took > SLOW and outcome["kind"] == "returned" and len(inputs) > 5:
            # Some libraries build large tables when they are first used. Done once here, every later input starts with them.
            warm = True
            warm_up(run, item, home, files)


def main():
    with open("/job/job.json", encoding="utf-8") as handle:
        job = json.load(handle)
    sys.path[:0] = [os.path.normpath(os.path.join("/repo", root)) for root in job.get("roots", ["", "src", "lib"])]
    sys.setrecursionlimit(3000)
    mark = os.environ.pop("TWO_RAVENS_MARK")
    out = os.dup(1)

    def emit(entry):
        # One write per line, so lines of trials that run at the same time don't mix.
        os.write(out, (mark + json.dumps(entry) + "\n").encode())

    waiting, running = list(job["trials"]), {}
    started = time.monotonic()
    job["latest"] = started + LATEST_SECONDS
    while waiting or running:
        while waiting and len(running) < job.get("parallel", 4):
            # Trials that don't load leave their time to the ones after them.
            left = started + FLIGHT_SECONDS - time.monotonic()
            spec = waiting.pop(0)
            spec["share"] = max(2.0, left * job.get("parallel", 4) / max(len(waiting) + 1 + len(running), job.get("parallel", 4)))
            pid = os.fork()
            if pid == 0:
                try:
                    trial(job, spec, emit)
                except BaseException as error:
                    emit({"trial": spec["id"], "load": {"kind": "load-error", "type": type(error).__name__, "text": clean(str(error))}})
                finally:
                    os._exit(0)
            running[pid] = spec
        pid, _ = os.wait()
        running.pop(pid, None)
    emit({"done": True})


main()
