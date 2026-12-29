"""Reads both versions of a project without running them, and prints what an agent needs to test a change:
the changed functions, the public functions that lead to them, tests that use them, and the words and numbers in the change."""
import ast
import collections
import json
import os
import re

BUDGET = {"code": 14000, "tests": 6000, "usage": 2200}
job = json.load(open("/job/job.json", encoding="utf-8"))


def parse(root, path):
    try:
        with open(os.path.join(root, path), encoding="utf-8", errors="replace") as handle:
            text = handle.read()
        return text, ast.parse(text)
    except (OSError, SyntaxError, ValueError):
        return "", None


def functions(tree):
    """Every function with its dotted name, inner ones included."""
    found = []

    def walk(node, names, owner):
        for child in ast.iter_child_nodes(node):
            if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
                found.append((".".join([*names, child.name]), child, owner))
                walk(child, [*names, child.name], owner)
            elif isinstance(child, ast.ClassDef):
                walk(child, [*names, child.name], child)
            else:
                walk(child, names, owner)

    if tree:
        walk(tree, [], None)
    return found


def first_line(node):
    return min([node.lineno, *(item.lineno for item in getattr(node, "decorator_list", []))])


def signature(text, node):
    source = ast.get_source_segment(text, node) or ""
    head = source.split("\n")
    end = node.body[0].lineno - node.lineno if node.body else 1
    return " ".join(line.strip() for line in head[:max(1, end)])[:400]


def public(name):
    return not any(part.startswith("_") and not (part.startswith("__") and part.endswith("__")) for part in name.split("."))


ROOTS = sorted((root for root in job.get("roots", ["", "src", "lib"]) if not root.startswith(".")), key=len, reverse=True)


def module_of(path):
    root = next((root for root in ROOTS if root and path.startswith(root + "/")), "")
    parts = path[len(root):].strip("/").split("/")
    parts[-1] = parts[-1][:-3]
    return ".".join(part for part in parts if part != "__init__")


def is_test(path):
    return bool(re.search(r"(^|/)(tests?|testing|benchmarks?|docs?|examples?)/|(^|/)(test_[^/]*|[^/]*_test|conftest)\.py$", path))


files = []
for folder, folders, names in os.walk("/new"):
    folders[:] = [name for name in folders if not name.startswith(".") and name not in ("node_modules", "venv")]
    files += [os.path.relpath(os.path.join(folder, name), "/new") for name in names if name.endswith(".py")]
# In a repository with many projects, the changed one comes first.
near = {place["path"].split("/")[0] for place in job["places"]} | {root for root in ROOTS if root}
files = sorted(files, key=lambda path: (not any(path.startswith(folder + "/") for folder in near), path))[:3000]

changed, words, numbers = collections.OrderedDict(), set(), set()
outside = []  # changed places that run at import, such as import lines and constants
for number, place in enumerate(job["places"]):
    within = False
    for side, root in (("old", "/old"), ("new", "/new")):
        text, tree = parse(root, place["path"])
        start, count = place[side]
        if not tree or count == 0:
            continue
        lines = text.split("\n")[start - 1:start - 1 + count]
        for literal in re.findall(r"'([^'\n]{1,30})'|\"([^\"\n]{1,30})\"", "\n".join(lines)):
            words.add(literal[0] or literal[1])
        numbers.update(int(number) for number in re.findall(r"(?<![\w.])\d{1,9}(?![\w.])", "\n".join(lines)))
        inside = [item for item in functions(tree) if first_line(item[1]) < start + count and start <= (item[1].end_lineno or 0)]
        # A signature or a decorator runs at import, the body when it's called.
        within = within or any(item[1].body[0].lineno < start + count and start <= item[1].end_lineno for item in inside)
        for name, node, owner in inside:
            changed.setdefault((place["path"], name), {})[side] = (text, node, owner)

    if not within:
        outside.append(number)

calls = collections.defaultdict(list)
trees = {}
for path in files:
    if is_test(path):
        continue
    text, tree = parse("/new", path)
    trees[path] = (text, tree)
    for name, node, _ in functions(tree):
        for child in ast.walk(node):
            if isinstance(child, ast.Call):
                target = child.func.attr if isinstance(child.func, ast.Attribute) else getattr(child.func, "id", None)
                if target:
                    calls[target].append((path, name, node))


exports, api = {}, []
for path, (text, tree) in trees.items():
    if path.endswith("__init__.py") and tree and module_of(path).count(".") <= 1:
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom):
                for alias in node.names:
                    exports.setdefault(alias.asname or alias.name, module_of(path))
        for node in tree.body:
            if isinstance(node, (ast.FunctionDef, ast.ClassDef)):
                exports.setdefault(node.name, module_of(path))


def entries(simple):
    """Public functions that lead to this one: the nearest, and further up those that the package offers directly."""
    queue, seen, found = collections.deque([(simple, [simple])]), {simple}, []
    while queue and len(found) < 6 and len(seen) < 400:
        target, chain = queue.popleft()
        for path, name, node in calls.get(target, []):
            short = name.split(".")[-1]
            if short == "__init__" and "." in name:
                short = name.split(".")[-2]
            if short in seen:
                continue
            seen.add(short)
            offered = name.split(".")[0] in exports
            if public(name) and (offered or public(module_of(path))) and (offered or not any(not item["offered"] for item in found[:2])):
                item = {"module": exports.get(name.split(".")[0], module_of(path)), "name": name, "signature": signature(trees[path][0], node), "through": [name, *chain][:7], "offered": offered}
                found.append(item)
            if not offered and len(chain) < 7:
                queue.append((short, [short, *chain]))
    return sorted(found, key=lambda item: not item["offered"])[:4]


# What a new user of the project would read first.
for path, (text, tree) in trees.items():
    for name, node, owner in functions(tree):
        if name in exports and "." not in name and public(name):
            api.append(f"{signature(text, node).removeprefix('def ')}  {(ast.get_docstring(node) or '').strip().splitlines()[0][:90] if ast.get_docstring(node) else ''}".strip())
    for node in (tree.body if tree else []):
        if isinstance(node, ast.ClassDef) and node.name in exports and public(node.name):
            init = next((item for item in node.body if isinstance(item, ast.FunctionDef) and item.name == "__init__"), None)
            api.append(f"class {node.name}: {signature(text, init).removeprefix('def __init__') if init else ''}  {(ast.get_docstring(node) or '').strip().splitlines()[0][:90] if ast.get_docstring(node) else ''}".strip())
usage = ""
for name in sorted(os.listdir("/new")):
    if name.lower().startswith("readme"):
        with open(os.path.join("/new", name), encoding="utf-8", errors="replace") as handle:
            readme = handle.read()
        blocks = re.findall(r"```(?:python|py|pycon)[^\n]*\n(.*?)```", readme, re.S) or re.findall(r"(?:code-block:: python|sourcecode:: python|::)\s*\n((?:\s*\n|[ \t]+.*\n)+)", readme) or re.findall(r"((?:>>> .*\n(?:\.\.\. .*\n|(?!>>>).*\S.*\n)*)+)", readme)
        for block in blocks:
            if len(usage) + len(block) < BUDGET["usage"] and re.search(r"import|\(", block):
                usage += block.strip("\n") + "\n\n"
        break

out, used = [], 0
for (path, name), sides in changed.items():
    owner = next(iter(sides.values()))[2]
    top = name.split(".")[0]
    # A plain name inside a private module is private too, unless the package offers it.
    entry = {"path": path, "module": module_of(path), "name": name, "public": public(name) and (top in exports or public(module_of(path)))}
    if top in exports:
        entry["exportedFrom"] = exports[top]
    for side in ("old", "new"):
        if side in sides:
            text, node, _ = sides[side]
            source = "\n".join(text.split("\n")[first_line(node) - 1:node.end_lineno])
            room = max(0, min(5000, BUDGET["code"] - used))
            entry[side] = source if len(source) <= room else source[:room] + "\n# … cut"
            used += len(entry[side])
    if owner is not None:
        text = next(iter(sides.values()))[0]
        doc = ast.get_docstring(owner) or ""
        init = next((node for node in owner.body if isinstance(node, ast.FunctionDef) and node.name == "__init__"), None)
        entry["class"] = {"name": owner.name, "bases": [ast.unparse(base) for base in owner.bases], "doc": doc[:600], **({"init": signature(text, init)} if init else {})}
    if not entry["public"] or name.split(".")[-1].startswith("__"):
        # Nobody calls __delitem__ by its name, so look who uses the class.
        short = name.split(".")[-1]
        ways = entries(short) if not short.startswith("__") else []
        entry["entries"] = ways or (entries(name.split(".")[-2]) if "." in name else [])
    out.append(entry)

wanted = {entry["name"].split(".")[-1] for entry in out if not entry["name"].split(".")[-1].startswith("__")}
wanted |= {entry["class"]["name"] for entry in out if "class" in entry} | {item["name"].split(".")[-1] for entry in out for item in entry.get("entries", [])}
tests = []
for path in files:
    if re.search(r"(^|/)(test_[^/]*|[^/]*_test|tests?)\.py$", path) or re.search(r"(^|/)tests?/", path):
        text, tree = parse("/new", path)
        for name, node, _ in functions(tree):
            source = ast.get_source_segment(text, node) or ""
            hits = sum(len(re.findall(rf"\b{re.escape(word)}\b", source)) for word in wanted if len(word) > 2)
            # Helpers count too: they often show how the project's objects are made.
            if hits and len(source) < 2500 and "." not in name.replace("Test", "", 1).split(".", 1)[-1]:
                tests.append((hits / (1 + len(source) / 800) + (0.5 if not node.name.startswith("test") else 0), path, source))
imports = {}
picked, used = [], 0
for _, path, source in sorted(tests, key=lambda item: -item[0]):
    if used + len(source) > BUDGET["tests"]:
        continue
    if path not in imports:
        text, tree = parse("/new", path)
        imports[path] = "\n".join(line for node in tree.body if isinstance(node, (ast.Import, ast.ImportFrom)) for line in [ast.get_source_segment(text, node) or ""])[:700]
    picked.append({"path": path, "code": source})
    used += len(source)

around = {n + d for n in numbers for d in (-1, 0, 1) if n < 10 ** 6}
packages = sorted({module_of(path).split(".")[0] for path in trees if module_of(path)})
print(json.dumps({"packages": packages, "offered": sorted(name for name in exports if public(name)), "outside": outside, "changed": out, "tests": picked, "imports": imports, "usage": usage, "api": api[:40], "words": sorted(words)[:60], "numbers": sorted(around)[:30]}))
