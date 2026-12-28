"""Finds the other two kinds of pull request, again by running tests. Runs inside a container without network.

clean:     a refactor after which every test behaves as before: its own tests, and the project's tests from later on.
           The tests must run most of the changed lines, or the agreement would mean nothing.
announced: a change on purpose. Tests that passed before it fail after it, the same commit edits those tests, and its
           message says so. A person still has to read each one.
"""
import ast
import json
import os
import re
import subprocess
import sys
import time

from mine import DEADLINE, ENV, OUT, REPO, WORK, changed, git, is_source, is_test

REFACTOR = re.compile(r"refactor|simplif|clean.?up|moderni[sz]e|pyupgrade|f-strings?|optimi[sz]|speed|faster|reduce|dedup|extract|inline|tidy|use (?!case)\w+ (instead|over)|unnecessary|redundant|walrus|comprehension", re.I)
PURPOSE = re.compile(r"breaking|now (raises?|returns?|accepts?|requires?)|no longer|instead of|change[sd]? (the )?(default|behaviou?r)|drop(ped)? support|disallow|reject|stricter|remove[sd]? (the )?(deprecated|support)", re.I)
BROKEN = re.compile(r"\bfix|\bbug|revert|regress", re.I)


def later_tests(commit, history, position):
    """The project's test files about 80 merges later."""
    later = history[max(0, position - 80)]
    return later, [f for f in git("ls-tree", "-r", "--name-only", later).split("\n") if is_test(f)]


def run_all(commit, test_commit, test_files, cover=()):
    git("checkout", "-q", "-f", "--detach", commit)
    git("clean", "-q", "-fdx")
    git("checkout", "-q", test_commit, "--", *test_files)
    modules = [f for f in test_files if re.search(r"(^|/)test_[^/]*\.py$|_tests?\.py$|(^|/)tests?\.py$", f)]
    command = [sys.executable, "-m", "coverage", "run", f"--include={','.join(cover)}", "-m", "pytest"] if cover else [sys.executable, "-m", "pytest"]
    command += ["-q", "-rA", "--tb=no", "-p", "no:cacheprovider", "-W", "ignore", "-o", "addopts=", "-o", "filterwarnings=", *modules]
    try:
        done = subprocess.run(command, cwd=WORK, capture_output=True, text=True, errors="replace", env={**ENV, "PYTHONHASHSEED": "1"}, timeout=25)
    except subprocess.TimeoutExpired:
        raise RuntimeError("tests took too long") from None
    return {m[2]: m[1] for m in re.finditer(r"^(PASSED|FAILED|ERROR) (\S+(?:\[.*?\])?)(?: - .*)?$", done.stdout, re.M)}


def meaning(commit, path):
    """The code without docstrings, comments and annotations, to skip changes that can't matter."""
    try:
        tree = ast.parse(git("show", f"{commit}:{path}", check=False))
    except SyntaxError:
        return None
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            node.returns = None
        if isinstance(node, ast.arg):
            node.annotation = None
        body = getattr(node, "body", None)
        if isinstance(body, list) and body and isinstance(body[0], ast.Expr) and isinstance(body[0].value, ast.Constant):
            node.body = body[1:] or [ast.Pass()]
    return ast.dump(tree)


def new_lines(commit, path):
    lines = set()
    for start, count in re.findall(r"^@@ -\S+ \+(\d+)(?:,(\d+))? @@", git("diff", "-U0", f"{commit}^1", commit, "--", path), re.M):
        lines.update(range(int(start), int(start) + int(count or 1)))
    return lines


def share_run(commit, sources):
    """The share of changed statements that the last run_all with cover ran."""
    subprocess.run([sys.executable, "-m", "coverage", "json", "-q", "-o", "/tmp/cover.json"], cwd=WORK, env=ENV, capture_output=True, check=False)
    with open("/tmp/cover.json", encoding="utf-8") as handle:
        files = json.load(handle)["files"]
    ran = total = 0
    for path in sources:
        report = files.get(path, {"executed_lines": [], "missing_lines": []})
        lines = new_lines(commit, path)
        ran += len(lines & set(report["executed_lines"]))
        total += len(lines & (set(report["executed_lines"]) | set(report["missing_lines"])))
    return ran / total if total else 0


def study(commit, message, history, position):
    files = changed(commit)
    sources = [f for f in files if is_source(f)]
    if not 1 <= len(sources) <= 4 or all(meaning(commit, f) == meaning(f"{commit}^1", f) for f in sources):
        return None
    stat = git("diff", "--numstat", "--no-renames", f"{commit}^1", commit, "--", *sources).split("\n")[:-1]
    lines = sum(int(n) for row in stat for n in row.split("\t")[:2] if n.isdigit())
    if not 4 <= lines <= 160:
        return None
    case = {"commit": commit, "date": git("log", "-1", "--format=%cs", commit).strip(), "files": sources, "lines": lines, "message": message[:1500]}
    edited_tests = [f for f in files if is_test(f)]
    if PURPOSE.search(message) and edited_tests:
        old_tests = [f for f in git("ls-tree", "-r", "--name-only", f"{commit}^1").split("\n") if f in edited_tests]
        if not old_tests:
            return None
        before = run_all(f"{commit}^1", f"{commit}^1", old_tests)
        after = run_all(commit, f"{commit}^1", old_tests)
        broken = [t for t, status in before.items() if status == "PASSED" and after.get(t) == "FAILED"]
        return {"kind": "announced", **case, "tests": broken[:6]} if 1 <= len(broken) <= 25 else None
    if not REFACTOR.search(message) or BROKEN.search(message):
        return None
    later, test_files = later_tests(commit, history, position)
    after = run_all(commit, later, test_files, cover=[f"{WORK}/{f}" for f in sources])
    passed = sum(status == "PASSED" for status in after.values())
    if passed < 30:
        return None
    share = share_run(commit, sources)
    if share < 0.8 or run_all(f"{commit}^1", later, test_files) != after:
        return None
    return {"kind": "clean", **case, "testsPassed": passed, "changedLinesRun": round(share, 2)}


def main():
    subprocess.run(["git", "config", "--global", "--add", "safe.directory", "*"], check=True, env=ENV)
    subprocess.run(["git", "clone", "-q", "--local", "--no-hardlinks", REPO, WORK], check=True, env=ENV)
    log = git("log", "--first-parent", "--min-parents=1", "--since=2018-01-01", "--format=%H%x1f%s%n%n%b%x1e")
    commits = [entry.strip().split("\x1f") for entry in log.split("\x1e") if "\x1f" in entry]
    history = [c for c, _ in commits]
    wanted = [(i, c, text) for i, (c, text) in enumerate(commits) if REFACTOR.search(text) or PURPOSE.search(text)]
    found = {"clean": [], "announced": []}
    studied = 0
    for position, commit, message in wanted:
        if time.time() > DEADLINE or all(len(cases) >= 6 for cases in found.values()):
            break
        studied += 1
        try:
            case = study(commit, message, history, position)
        except (RuntimeError, OSError, ValueError, KeyError) as error:
            print("skip", commit[:8], str(error)[:100], file=sys.stderr)
            continue
        if case and len(found[case["kind"]]) < 6:
            found[case["kind"]].append(case)
            with open(OUT, "w", encoding="utf-8") as handle:
                json.dump(found["clean"] + found["announced"], handle, indent=1)
    print(f"{os.path.basename(REPO)}: {len(found['clean'])} clean, {len(found['announced'])} announced from {studied} of {len(wanted)}")


if __name__ == "__main__":
    main()
