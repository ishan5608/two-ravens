"""Finds pull requests that broke something, by running tests. Runs inside a container without network.

A bug fix usually brings a test. If that test passes on some older version, the bug was not always there: one change
introduced it. This walks back through the main branch until the test passes, then bisects to that change.

A case is kept only if its tests pass before the breaking change, fail after it, and pass after the fix.
"""
import json
import os
import re
import subprocess
import sys
import time

REPO, OUT, SECONDS = sys.argv[1], sys.argv[2], int(sys.argv[3])
WORK = "/tmp/work"
DEADLINE = time.time() + SECONDS
study_until = DEADLINE
STEPS = (0, 1, 3, 7, 15, 31, 63, 127, 255)
STRONG = re.compile(r"regress|broke\b|broken (by|since|in)|no longer|introduced (in|by)|used to|again\b|restore|revert", re.I)
SPEED = re.compile(r"performance|quadratic|speed|slow|denial|\bdos\b|memory|typing|type hint|annotation|mypy", re.I)
FIX = re.compile(r"\bfix|\bbug|issue|correct|wrong|#\d+", re.I)
ENV = {**os.environ, "HOME": "/tmp", "PYTHONPATH": f"{WORK}:{WORK}/src", "PYTHONDONTWRITEBYTECODE": "1"}


def git(*args, check=True):
    done = subprocess.run(["git", "-C", WORK, *args], capture_output=True, text=True, errors="replace", env=ENV)
    if check and done.returncode:
        raise RuntimeError(done.stderr[-300:])
    return done.stdout


def is_test(path):
    return bool(re.search(r"(^|/)(tests?|testing)/|(^|/)test_[^/]*$|_tests?\.py$|(^|/)tests?\.py$|conftest", path))


def is_source(path):
    return path.endswith(".py") and not is_test(path) and not re.search(r"(^|/)(docs?|examples?|benchmarks?|scripts?|tools)/|(^|/)(setup|noxfile|conf)\.py$", path)


def changed(commit):
    return git("diff", "--name-only", "--no-renames", f"{commit}^1", commit).split("\n")[:-1]


def touched(commit, test_modules):
    """Names of the test functions a commit added or edited."""
    diff = git("diff", "-U0", f"{commit}^1", commit, "--", *test_modules)
    return sorted(set(re.findall(r"^(?:\+\s*|@@.*?@@\s*)(?:async )?def (test\w*)", diff, re.M)))


def run(tests, names=(), seconds=5):
    """The outcome of each test, by id. A run that hangs ends the study of this fix."""
    if time.time() > study_until:
        raise RuntimeError("this fix took too long")
    command = [sys.executable, "-m", "pytest", "-q", "-rA", "--tb=no", "-p", "no:cacheprovider", "-W", "ignore", "-o", "addopts=", "-o", "filterwarnings=", *tests]
    if names:
        command += ["-k", " or ".join(names)]
    try:
        done = subprocess.run(command, cwd=WORK, capture_output=True, text=True, errors="replace", env=ENV, timeout=seconds)
    except subprocess.TimeoutExpired:
        raise RuntimeError("tests took too long") from None
    return {m[2]: m[1] for m in re.finditer(r"^(PASSED|FAILED|ERROR) (\S+(?:\[.*?\])?)(?: - .*)?$", done.stdout, re.M)}


def outcomes(commit, test_commit, test_files, tests, names=()):
    """Runs tests as they were at test_commit against the code of another commit."""
    git("checkout", "-q", "-f", "--detach", commit)
    git("clean", "-q", "-fdx")
    git("checkout", "-q", test_commit, "--", *test_files)
    return run(tests, names)


def passing(commit, fix, test_files, tests):
    result = outcomes(commit, fix, test_files, tests)
    return [test for test in tests if result.get(test) == "PASSED"]


def study(fix):
    files = changed(fix)
    test_files = [f for f in files if is_test(f) and git("cat-file", "-t", f"{fix}:{f}", check=False).strip() == "blob"]
    test_modules = [f for f in test_files if f.endswith(".py") and "conftest" not in f]
    sources = [f for f in files if is_source(f)]
    if not test_modules or len(test_modules) > 4 or not 1 <= len(sources) <= 6:
        return None
    names = touched(fix, test_modules)
    if not 1 <= len(names) <= 20:
        return None
    after = outcomes(fix, fix, test_files, test_modules, names)
    if "PASSED" not in after.values():
        return None
    before = outcomes(f"{fix}^1", fix, test_files, test_modules, names)
    tests = [t for t, status in after.items() if status == "PASSED" and before.get(t) == "FAILED"][:6]
    if not tests:
        return None
    history = git("rev-list", "--first-parent", "--min-parents=1", "-n", "256", f"{fix}^1", "--", *sources).split()
    low = -1  # newest index whose parent is known to fail
    for step in STEPS:
        step = min(step, len(history) - 1)
        if step <= low or time.time() > DEADLINE:
            break
        good = passing(f"{history[step]}^1", fix, test_files, tests)
        if good:
            tests, high = good, step
            break
        low = step
    else:
        return None
    if time.time() > DEADLINE or "high" not in locals():
        return None
    while high - low > 1:
        middle = (low + high) // 2
        if passing(f"{history[middle]}^1", fix, test_files, tests) == tests:
            high = middle
        else:
            low = middle
    breaking = history[high]
    # Check the whole claim again on the exact three versions.
    if passing(f"{breaking}^1", fix, test_files, tests) != tests or passing(breaking, fix, test_files, tests) or passing(fix, fix, test_files, tests) != tests:
        return None
    code = [f for f in changed(breaking) if is_source(f)]
    stat = git("diff", "--numstat", "--no-renames", f"{breaking}^1", breaking, "--", *code).split("\n")[:-1] if code else []
    lines = sum(int(n) for row in stat for n in row.split("\t")[:2] if n.isdigit())
    if not code:
        return None
    show = lambda c: git("log", "-1", "--format=%s%n%n%b", c).strip()[:1500]
    return {"commit": breaking, "repairedBy": fix, "date": git("log", "-1", "--format=%cs", breaking).strip(), "tests": tests, "files": code, "lines": lines,
            "message": show(breaking), "repairMessage": show(fix)}


def main():
    global study_until
    subprocess.run(["git", "config", "--global", "--add", "safe.directory", "*"], check=True, env=ENV)
    subprocess.run(["git", "clone", "-q", "--local", "--no-hardlinks", REPO, WORK], check=True, env=ENV)
    log = git("log", "--first-parent", "--min-parents=1", "--since=2016-01-01", "--format=%H%x1f%s %b%x1e")
    commits = [entry.strip().split("\x1f") for entry in log.split("\x1e") if "\x1f" in entry]
    commits = [(c, text) for c, text in commits if not SPEED.search(text)]
    strong = [c for c, text in commits if STRONG.search(text)]
    likely = [c for c, text in commits if not STRONG.search(text) and FIX.search(text)]
    found, seen, studied = [], set(), 0
    for fix in strong + likely:
        if time.time() > DEADLINE:
            break
        studied += 1
        study_until = min(DEADLINE, time.time() + 30)
        try:
            case = study(fix)
        except (RuntimeError, OSError) as error:
            print("skip", fix[:8], str(error)[:100], file=sys.stderr)
            continue
        if case and case["commit"] not in seen:
            seen.add(case["commit"])
            found.append(case)
            with open(OUT, "w", encoding="utf-8") as handle:
                json.dump(found, handle, indent=1)
    print(f"{os.path.basename(REPO)}: {len(found)} cases from {studied} of {len(strong) + len(likely)} fixes")


if __name__ == "__main__":
    main()
