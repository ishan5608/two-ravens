import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { RunFolder } from "../src/runlog.ts";

const CHILD = fileURLToPath(new URL("kill-child.ts", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "two-ravens-kill-"));
const repo = join(root, "repo");
const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]).toString().trim();
after(() => rmSync(root, { recursive: true, force: true }));
before(() => {
  execFileSync("git", ["init", "-q", repo]);
  writeFileSync(join(repo, "lib.py"), "def double(n):\n    return n + n\n");
  git("add", ".");
  git("commit", "-q", "-m", "old");
  writeFileSync(join(repo, "lib.py"), "def double(n):\n    return n ** 2 + 1\n"); // same for 1, not for 2
  git("commit", "-q", "-am", "new");
});

const steps = (run: RunFolder) => {
  const file = join(run.path, "steps.jsonl");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").length - 1 : 0;
};

/** Runs the review in its own process. With `killAt` it dies by SIGKILL once that many steps are saved. */
function work(runs: string, run: RunFolder, killAt?: number): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CHILD, runs], { stdio: ["ignore", "ignore", "pipe"] });
    let errors = "";
    child.stderr.on("data", (text) => (errors += text));
    const watch = setInterval(() => killAt !== undefined && steps(run) >= killAt && child.kill("SIGKILL"), 2);
    child.on("exit", (code, signal) => {
      clearInterval(watch);
      if (signal === null && code !== 0) reject(new Error(errors));
      else resolve(signal);
    });
  });
}

// 6 model replies and 2 probes. Killed at 2 and 4, a probe is running in Docker at that moment.
for (const killAt of [0, 1, 2, 3, 4, 5, 6, 7]) {
  test(`killed with ${killAt} steps saved, the review still finishes`, { concurrency: true }, async () => {
    const runs = join(root, `runs-${killAt}`);
    const run = RunFolder.create(runs, { title: "t", repo, baseSha: git("rev-parse", "HEAD~1"), headSha: git("rev-parse", "HEAD"), description: "Faster", project: "p", decisions: [], model: "scripted", agent: "test" });
    assert.equal(await work(runs, run, killAt), "SIGKILL");
    assert.equal(run.report, undefined);
    assert.equal(await work(runs, run), null);
    assert.match(run.report ?? "", /Doubling 2 changed[\s\S]*old: returned 4\nnew: returned 5/);
    assert.equal(steps(run), 8);
  });
}
