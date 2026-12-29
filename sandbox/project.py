"""Reads what a project needs to run, without running anything of it: the Python version it wants, its dependencies,
and the folders its code is imported from. Prints JSON. Arguments: the changed files."""
import ast
import configparser
import json
import os
import re
import sys
import tomllib

OLD, NEW = "/old", "/new"
VERSIONS = ["3.11", "3.13", "3.12", "3.14", "3.10"]  # the first one that the project allows
CONFIG = ("pyproject.toml", "setup.cfg", "setup.py")


def read(*parts):
    try:
        with open(os.path.join(*parts), encoding="utf-8", errors="replace") as handle:
            return handle.read()
    except OSError:
        return ""


def toml(*parts):
    try:
        return tomllib.loads(read(*parts))
    except tomllib.TOMLDecodeError:
        return {}


def ini(*parts):
    config = configparser.ConfigParser(interpolation=None, strict=False)
    try:
        config.read_string(read(*parts))
    except configparser.Error:
        pass
    return config


def plain_name(line):
    return re.sub(r"[-_.]+", "-", re.match(r"[A-Za-z0-9._-]*", line.strip()).group()).lower()


def requirements(root, path, seen=()):
    """The lines of a requirements file, with the files it includes. Options, links and paths are left out."""
    if path in seen or len(seen) > 5:
        return []
    found = []
    for line in read(root, path).replace("\\\n", " ").splitlines():
        line = re.sub(r"(^|\s)#.*", "", line).split(" --hash")[0].strip()
        include = re.match(r"(?:-r|--requirement)[ =]?\s*(\S+)", line)
        if include:
            found += requirements(root, os.path.normpath(os.path.join(os.path.dirname(path), include.group(1))), (*seen, path))
        elif line and not re.match(r"[-./~]", line) and "://" not in line:
            found.append(line)
    return found


def setup_arguments(root, folder):
    """The arguments of setup() in setup.py, as far as they are written down as plain values."""
    try:
        tree = ast.parse(read(root, folder, "setup.py"))
    except (SyntaxError, ValueError):
        return {}, ""
    names = {target.id: node.value for node in ast.walk(tree) if isinstance(node, ast.Assign) for target in node.targets if isinstance(target, ast.Name)}

    def value(node, depth=0):
        if isinstance(node, ast.Name) and depth < 5:
            return value(names.get(node.id), depth + 1)
        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
            left, right = value(node.left, depth + 1), value(node.right, depth + 1)
            return left + right if type(left) is type(right) and isinstance(left, (list, str)) else left if isinstance(left, list) else right if isinstance(right, list) else None
        try:
            return ast.literal_eval(node) if node is not None else None
        except (ValueError, TypeError, SyntaxError):
            return None

    found = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and getattr(node.func, "attr", getattr(node.func, "id", "")) == "setup":
            for keyword in node.keywords:
                found[keyword.arg] = value(keyword.value)
    files = " ".join(node.value for node in ast.walk(tree) if isinstance(node, ast.Constant) and isinstance(node.value, str) and re.search(r"req[\w./-]*\.(txt|in)$", node.value))
    return found, files


def flat(value):
    if isinstance(value, dict):
        return [line for item in value.values() for line in flat(item)]
    if isinstance(value, (list, tuple)):
        return [line for item in value for line in flat(item)]
    return [line.strip() for line in value.splitlines() if line.strip() and not line.strip().startswith("#")] if isinstance(value, str) else []


def poetry_names(table):
    # Poetry has its own version syntax, so take the names and let pip pick the versions.
    return [name for name, spec in table.items() if name.lower() != "python" and not (isinstance(spec, dict) and (spec.get("path") or spec.get("git")))]


def describe(root, folder):
    """What one project says about itself. `dependencies` is None when only its build would know them."""
    pyproject, cfg = toml(root, folder, "pyproject.toml"), ini(root, folder, "setup.cfg")
    project, tool = pyproject.get("project", {}), pyproject.get("tool", {})
    poetry, setuptools = tool.get("poetry", {}), tool.get("setuptools", {})
    setup, setup_files = setup_arguments(root, folder)
    files = [name for name in flat(setuptools.get("dynamic", {}).get("dependencies", {}).get("file", []) if isinstance(setuptools.get("dynamic", {}).get("dependencies", {}), dict) else [])]
    files += flat(tool.get("hatch", {}).get("metadata", {}).get("hooks", {}).get("requirements_txt", {}).get("files", []))
    if "dependencies" in project:
        dependencies = flat(project["dependencies"])
    elif "dependencies" in poetry:
        dependencies = [name for name in poetry_names(poetry["dependencies"]) if not (isinstance(poetry["dependencies"][name], dict) and poetry["dependencies"][name].get("optional"))]
    elif files:
        dependencies = [line for name in files for line in requirements(root, os.path.normpath(os.path.join(folder, name)))]
    elif cfg.has_option("options", "install_requires"):
        dependencies = flat(cfg.get("options", "install_requires"))
    elif isinstance(setup.get("install_requires"), (list, tuple, str)):
        dependencies = flat(setup["install_requires"])
    elif setup and "install_requires" not in setup and "dependencies" not in project.get("dynamic", []):
        dependencies = []
    else:
        candidates = [name for name in [*setup_files.split(), "requirements.txt", "requirements/base.txt", "requirements/default.txt"] if os.path.isfile(os.path.join(root, folder, name))]
        dependencies = requirements(root, os.path.normpath(os.path.join(folder, candidates[0]))) if candidates else ([] if project and "dependencies" not in project.get("dynamic", []) else None)
    extras = flat(project.get("optional-dependencies", {})) + [line for group in pyproject.get("dependency-groups", {}).values() for line in flat([item for item in group if isinstance(item, str)])]
    extras += poetry_names(poetry.get("dependencies", {})) + poetry_names(poetry.get("dev-dependencies", {})) + [name for group in poetry.get("group", {}).values() for name in poetry_names(group.get("dependencies", {}))]
    extras += [line for _, text in (cfg.items("options.extras_require") if cfg.has_section("options.extras_require") else []) for line in flat(text)] + flat(setup.get("extras_require"))
    python = project.get("requires-python") or (cfg.get("options", "python_requires") if cfg.has_option("options", "python_requires") else None) or setup.get("python_requires")
    if not python and isinstance(poetry.get("dependencies", {}).get("python"), str):
        python = re.sub(r"\^(\d+)\.(\d+)[\d.]*", lambda match: f">={match[1]}.{match[2]},<{int(match[1]) + 1}", poetry["dependencies"]["python"]).replace("~", "~=")
    hatch = tool.get("hatch", {}).get("build", {})
    where = flat(setuptools.get("packages", {}).get("find", {}).get("where", []) if isinstance(setuptools.get("packages"), dict) else [])
    where += [str(item["from"]) for item in poetry.get("packages", []) if isinstance(item, dict) and item.get("from")]
    where += [os.path.dirname(name) for name in flat(hatch.get("targets", {}).get("wheel", {}).get("packages", [])) if os.path.dirname(name)]
    if isinstance(setup.get("package_dir"), dict):
        where += [item for item in setup["package_dir"].values() if isinstance(item, str)]
    generated = flat(tool.get("setuptools_scm", {}).get("write_to", "")) + flat(tool.get("setuptools_scm", {}).get("version_file", "")) + flat(hatch.get("hooks", {}).get("vcs", {}).get("version-file", "")) + flat(tool.get("pdm", {}).get("version", {}).get("write_to", ""))
    points = dict(project.get("entry-points", {}))
    if project.get("scripts"):
        points["console_scripts"] = project["scripts"]
    if isinstance(setup.get("entry_points"), dict):
        points.update({group: dict(part.split("=", 1) for part in flat(lines) if "=" in part) for group, lines in setup["entry_points"].items()})
    version = project.get("version") or poetry.get("version") or setup.get("version") or (cfg.get("metadata", "version") if cfg.has_option("metadata", "version") else None)
    name = project.get("name") or poetry.get("name") or setup.get("name") or (cfg.get("metadata", "name") if cfg.has_option("metadata", "name") else None)
    return {
        "name": name if isinstance(name, str) else None, "version": version if isinstance(version, str) and re.match(r"\d[\w.+!-]*$", version) else None,
        "dependencies": dependencies, "extras": extras, "python": python if isinstance(python, str) else None, "where": [os.path.normpath(item) for item in where if item not in ("", ".")],
        "generated": generated, "points": {group: {str(key).strip(): str(target).strip() for key, target in items.items()} for group, items in points.items() if isinstance(items, dict)},
    }


def allowed(spec):
    try:
        from pip._vendor.packaging.specifiers import SpecifierSet
        return [version for version in VERSIONS if SpecifierSet(spec or "").contains(f"{version}.99") or SpecifierSet(spec or "").contains(f"{version}.0")]
    except Exception:
        return []


folders, configs, own = [], [], {}
for folder, inside, names in os.walk(NEW):
    inside[:] = sorted(name for name in inside if not name.startswith(".") and name not in ("node_modules", "venv", "site-packages"))
    here = os.path.relpath(folder, NEW).replace("./", "")
    here = "" if here == "." else here
    if any(name in names for name in CONFIG):
        folders.append(here)
    configs += [os.path.join(here, name) for name in names if name == "pyproject.toml" or re.fullmatch(r"requirements[\w.-]*\.(txt|in)", name) or (name.endswith(".txt") and os.path.basename(here) == "requirements")]
    if "__init__.py" in names and here and not os.path.isfile(os.path.join(NEW, os.path.dirname(here), "__init__.py")) and not re.search(r"(^|/)(tests?|docs?|examples?)(/|$)", here):
        own.setdefault(os.path.basename(here), os.path.dirname(here))


def says_something(folder):
    pyproject = toml(NEW, folder, "pyproject.toml")
    return "project" in pyproject or "poetry" in pyproject.get("tool", {}) or os.path.isfile(os.path.join(NEW, folder, "setup.py")) or os.path.isfile(os.path.join(NEW, folder, "setup.cfg"))


def project_of(path):
    """The nearest folder above the file that describes a project. In a repository with many, each has its own needs."""
    folder = os.path.dirname(path)
    while folder:
        if folder in folders and says_something(folder):
            return folder
        folder = os.path.dirname(folder)
    return ""


def root_of(path, project, where):
    """The folder that imports of this file start from."""
    inside = os.path.relpath(path, project or ".")
    for name in [*where, "src", "lib", "python"]:
        if inside.startswith(name + "/") and not os.path.isfile(os.path.join(NEW, project, name, "__init__.py")):
            return os.path.normpath(os.path.join(project, name))
    # The highest package above the file counts: there can be folders without __init__.py in between.
    folder, root = os.path.dirname(path), None
    while folder and folder != project:
        if any(os.path.isfile(os.path.join(side, folder, "__init__.py")) for side in (NEW, OLD)):
            root = os.path.dirname(folder)
        folder = os.path.dirname(folder)
    return project if root is None else root


changed = sys.argv[1:]
projects = list(dict.fromkeys(project_of(path) for path in changed)) or [""]
told = {folder: describe(NEW, folder) for folder in projects}
before = {folder: describe(OLD, folder) for folder in projects if os.path.isdir(os.path.join(OLD, folder))}
roots, modules = [], {}
for path in changed:
    project = project_of(path)
    root = root_of(path, project, told[project]["where"])
    roots.append(root)
    parts = os.path.relpath(path, root or ".")[:-3].split("/")
    parts = parts[:-1] if parts[-1] == "__init__" else parts
    if parts and all(part.isidentifier() for part in parts):
        modules[path] = ".".join(parts)
roots += [folder for folder in projects]

dependencies = [line for item in told.values() for line in item["dependencies"] or []]
known = {plain_name(line) for line in dependencies}
# The old version may need something that this change made unnecessary.
dependencies += [line for item in before.values() for line in item["dependencies"] or [] if plain_name(line) not in known]
extras = [line for item in told.values() for line in item["extras"]]
for path in configs[:60]:
    extras += requirements(NEW, path) if not path.endswith(".toml") else [line for item in [describe(NEW, os.path.dirname(path))] for line in (item["dependencies"] or []) + item["extras"]]
python = next((versions[0] for versions in [allowed(item["python"]) for item in told.values() if item["python"]] if versions), VERSIONS[0])
mine = {plain_name(item["name"]) for item in told.values() if item["name"]}
print(json.dumps({
    "python": python, "projects": projects, "roots": list(dict.fromkeys(roots)), "modules": modules, "own": own,
    "dependencies": [line for line in dict.fromkeys(dependencies) if plain_name(line) not in mine], "extras": [line for line in dict.fromkeys(extras) if plain_name(line) not in mine],
    "known": all(item["dependencies"] is not None for item in told.values()),
    "packages": [{key: item[key] for key in ("name", "version", "points")} for item in told.values() if item["name"]],
    "generated": [os.path.normpath(os.path.join(folder, path)) for folder, item in told.items() for path in item["generated"]],
}))
