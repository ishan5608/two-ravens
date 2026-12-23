import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Comparison, parsePlaces } from "../src/comparison.ts";

test("reads and searches both versions, and never leaves the repository", (t) => {
  const repo = mkdtempSync(join(tmpdir(), "two-ravens-test-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args]);
  git("init", "-q");
  mkdirSync(join(repo, "tests"));
  symlinkSync("/etc/hostname", join(repo, "link.py"));
  for (const n of [1, 2]) {
    writeFileSync(join(repo, "lib.py"), `VALUE = ${n}\n`);
    writeFileSync(join(repo, "tests", "test_lib.py"), `EXPECTED = ${n}\n`);
    git("add", ".");
    git("commit", "-q", "-m", `Change ${n}`);
  }
  const comparison = new Comparison(repo, "HEAD^", "HEAD");
  t.after(() => comparison.close());
  assert.equal(comparison.message, "Change 2");
  assert.equal(comparison.read("old", "lib.py"), "VALUE = 1\n");
  assert.deepEqual(comparison.search("new", "VALUE"), ["lib.py:1: VALUE = 2"]);
  assert.match(comparison.diff, /VALUE = 2/);
  assert.doesNotMatch(comparison.diff, /EXPECTED/);
  for (const path of ["../../../etc/hostname", "link.py"]) assert.throws(() => comparison.read("new", path), /outside the repository/);
});

test("finds the changed places, also for added, removed and new files", () => {
  const diff = "--- a/a.py\n+++ b/a.py\n@@ -3 +3,2 @@ def f():\n-x\n+y\n+z\n@@ -9,2 +10,0 @@\n-p\n-q\n--- /dev/null\n+++ b/n.py\n@@ -0,0 +1 @@\n+n";
  assert.deepEqual(parsePlaces(diff), [
    { path: "a.py", old: [3, 1], new: [3, 2] },
    { path: "a.py", old: [9, 2], new: [10, 0] },
    { path: "n.py", old: [0, 0], new: [1, 1] },
  ]);
});
