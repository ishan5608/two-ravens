import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { prove } from "../src/comparison.ts";

let repo: string;
const git = (...args: string[]) =>
  execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args]);

before(() => {
  repo = mkdtempSync(join(tmpdir(), "two-ravens-test-"));
  git("init", "-q");
  for (const n of [1, 2]) {
    writeFileSync(join(repo, "lib.py"), `VALUE = ${n}\n\n\ndef used(a,\n         b=${n}):\n    return a\n\n\ndef unused():\n    return ${n}\n`);
    git("add", "lib.py");
    git("commit", "-q", "-m", String(n));
  }
});
after(() => rmSync(repo, { recursive: true, force: true }));
const run = (body: string, head = "HEAD") => prove(repo, "HEAD^", head, `import lib\n\ndef probe():\n${body}\n`);

test("proves a real change", async () => {
  const receipt = await run("    return lib.VALUE");
  assert.equal(receipt.verdict, "changed");
  assert.deepEqual([receipt.base[0], receipt.head[0]], [{ kind: "returned", text: "1" }, { kind: "returned", text: "2" }]);
});
test("set order is unstable, not a change", async () =>
  assert.equal((await run("    return list({'alpha', 'beta', 'gamma', 'delta', 'eps', 'zeta'})")).verdict, "unstable"));
test("memory addresses are not a change", async () => assert.equal((await run("    return object()")).verdict, "same"));
test("printing can't disturb the result", async () => assert.equal((await run("    print('x' * 9999)\n    return 1")).verdict, "same"));
test("an endless loop ends as a timeout", async () => {
  const receipt = await run("    while lib.VALUE == 2: pass\n    return 1");
  assert.equal(receipt.verdict, "changed");
  assert.equal(receipt.head[0].kind, "timeout");
});
test("no network, no writing to the code, no host secrets", async () => {
  process.env.TWO_RAVENS_TEST_SECRET = "leak";
  const receipt = await run(`    import os, socket
    seen = ['TWO_RAVENS_TEST_SECRET' in os.environ, os.getuid()]
    for action in (lambda: socket.create_connection(('1.1.1.1', 53), 2), lambda: open('/repo/lib.py', 'a')):
        try:
            action(); seen.append('allowed')
        except OSError:
            seen.append('blocked')
    return seen`);
  assert.deepEqual(receipt.head[0], { kind: "returned", text: "[False, 65534, 'blocked', 'blocked']" });
});
test("an unknown commit is an error, not a verdict", async () => { await assert.rejects(run("    return 1", "nope")); });
test("knows which changed places a probe ran", async () => {
  // Places: the constant (import time, never counted), the signature of used(), the body of unused().
  assert.deepEqual((await run("    return lib.VALUE")).reached, []);
  assert.deepEqual((await run("    return lib.used(1)")).reached, [1]);
  assert.deepEqual((await run("    lib.used(1)\n    return lib.unused()")).reached, [1, 2]);
});
test("finds packages in a src folder", async () => {
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src", "inner.py"), "VALUE = 'found'\n");
  git("add", "src");
  git("commit", "-q", "-m", "src layout");
  writeFileSync(join(repo, "lib.py"), "VALUE = 9\n");
  git("commit", "-q", "-am", "next");
  assert.deepEqual((await run("    import inner\n    return inner.VALUE")).head[0], { kind: "returned", text: "'found'" });
});
