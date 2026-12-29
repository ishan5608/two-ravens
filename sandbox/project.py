"""Prints the dependencies a project declares, as JSON. Only reads files: setup.py is never run."""
import configparser
import json
import os
import tomllib

ROOT = "/repo"
found, unknown = [], None
pyproject = os.path.join(ROOT, "pyproject.toml")
data = {}
if os.path.isfile(pyproject):
    with open(pyproject, "rb") as file:
        data = tomllib.load(file)
project = data.get("project", {})
poetry = data.get("tool", {}).get("poetry", {})
setup_cfg = configparser.ConfigParser(interpolation=None)
setup_cfg.read(os.path.join(ROOT, "setup.cfg"), encoding="utf-8")

if "dependencies" in project:
    found = project["dependencies"]
elif "dependencies" in poetry:
    # Poetry has its own version syntax, so take the names and let pip pick current versions.
    found = [name for name, spec in poetry["dependencies"].items()
             if name.lower() != "python" and not (isinstance(spec, dict) and spec.get("optional"))]
elif setup_cfg.has_option("options", "install_requires"):
    found = [line.strip() for line in setup_cfg.get("options", "install_requires").splitlines()]
elif "dependencies" in project.get("dynamic", []) or (not project and os.path.isfile(os.path.join(ROOT, "setup.py"))):
    unknown = "The dependencies are only known by running the project's setup, which Two Ravens doesn't do."
print(json.dumps({"dependencies": [str(line) for line in found if str(line).strip() and not str(line).startswith("#")], "unknown": unknown}))
