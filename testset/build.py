"""Writes cases/blind.json from the mined candidates that a person read and kept. Usage: build.py <corpus folder>"""
import hashlib
import json
import pathlib
import sys

HERE = pathlib.Path(__file__).parent
CORPUS = pathlib.Path(sys.argv[1])
KINDS = ("regression", "clean", "announced")
SHARE_HELD_OUT = 0.6

projects = {line.split("/")[1]: line for line in (HERE / "repos.txt").read_text().split("\n") if line and not line.startswith("#")}
kept = json.loads((HERE / "kept.json").read_text())


def split_of(project, salt):
    number = int(hashlib.sha256(f"{salt}:{project}".encode()).hexdigest(), 16)
    return "held-out" if number % 100 < SHARE_HELD_OUT * 100 else "dev"


def build(salt):
    cases = []
    for name, project in projects.items():
        mined = [c for folder in ("mine", "quiet") for path in [CORPUS / folder / f"{name}.json"] if path.exists() for c in json.loads(path.read_text())]
        for short, entry in kept.get(name, {}).items():
            candidate = next(c for c in mined if c["commit"].startswith(short) and (entry["kind"] != "regression") == ("kind" in c))
            repaired = {"repairedBy": candidate["repairedBy"]} if entry["kind"] == "regression" else {}
            cases.append({"id": f"{name}-{short[:6]}", "project": project, "commit": candidate["commit"], "kind": entry["kind"], "split": split_of(project, salt), **repaired, "note": entry["note"]})
    return cases


def balanced(cases):
    return all(sum(c["kind"] == kind and c["split"] == split for c in cases) >= 3 for kind in KINDS for split in ("dev", "held-out"))


# A whole project goes to one side, so nothing learned from a project's dev cases can help on its held-out ones.
# The first salt that puts three cases of every kind on both sides is used. Nobody picks which cases are hidden.
salt = next(n for n in range(1000) if balanced(build(n)))
seen = json.loads((HERE / "seen.json").read_text())
cases = seen + sorted(build(salt), key=lambda c: (c["split"], c["kind"], c["id"]))
(HERE.parent / "cases" / "blind.json").write_text(json.dumps(cases, indent=2) + "\n")
print("salt", salt)
for split in ("seen", "dev", "held-out"):
    print(split, {kind: sum(c["split"] == split and c["kind"] == kind for c in cases) for kind in KINDS}, "projects", len({c["project"] for c in cases if c["split"] == split}))
