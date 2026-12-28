import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { scriptedModel, type ScriptedTurn } from "@future-agi/omega-core/testing";
import type { Comparison, Receipt } from "../src/comparison.ts";
import { parsePullRequest } from "../src/github.ts";
import { render } from "../src/render.ts";
import { review } from "../src/review.ts";
import { RunFolder, RunLog, type RunStart } from "../src/runlog.ts";
import { planned } from "./script.ts";

const folder = mkdtempSync(join(tmpdir(), "two-ravens-resume-"));
after(() => rmSync(folder, { recursive: true, force: true }));

/** Results differ per probe, and the first of two probes in a turn is slower than the second. */
function world() {
  const ran: string[] = [];
  const prove = async (code: string): Promise<Receipt> => {
    ran.push(code);
    await new Promise((resolve) => setTimeout(resolve, code === "changed-slow" ? 30 : 1));
    const changed = code.startsWith("changed");
    return {
      baseSha: "a".repeat(40), headSha: "b".repeat(40), probe: code, verdict: changed ? "changed" : "same",
      base: [{ kind: "returned", text: "old" }], head: [{ kind: "returned", text: changed ? code : "old" }], reached: [0],
    };
  };
  const comparison = { baseSha: "a".repeat(40), headSha: "b".repeat(40), diff: "+ x", places: [{ path: "lib.py", old: [1, 1], new: [1, 1] }], message: "m", prove } as unknown as Comparison;
  return { ran, comparison };
}

const call = (id: string, name: string, args: object) => ({ id, name, arguments: args as never });
const probe = (id: string, code: string) => call(id, "run_probe", { planned: 1, question: "q", code });
const turns: ScriptedTurn[] = planned([
  { toolCalls: [probe("1", "same-1")] },
  { toolCalls: [probe("2", "changed-slow"), probe("3", "changed-fast")] },
  { toolCalls: [call("4", "report", { findings: [{ probe: 1, title: "Wrong", announced: "no" }] })] },
  { toolCalls: [call("5", "report", { findings: [{ probe: 2, title: "Slow one changed", announced: "no" }] })] },
  "done",
], "last");

test("a review stopped after any step ends with the same report, and repeats nothing that was saved", async () => {
  const whole = join(folder, "whole.jsonl");
  const first = world();
  const expected = render(await review(first.comparison, "text", { provider: scriptedModel({ turns }), log: new RunLog(whole) }));
  assert.match(expected, /Slow one changed[\s\S]*new: returned changed-slow/);
  const lines = readFileSync(whole, "utf8").trimEnd().split("\n");
  assert.equal(lines.length, 10); // 7 replies and 3 probes

  for (let kept = 0; kept <= lines.length; kept++) {
    const cuts: string[] = kept < lines.length ? ["", lines[kept].slice(0, 25)] : [""];
    for (const torn of cuts) {
      const file = join(folder, `cut-${kept}-${torn.length}.jsonl`);
      writeFileSync(file, lines.slice(0, kept).map((line) => `${line}\n`).join("") + torn);
      const saved = lines.slice(0, kept).map((line) => JSON.parse(line));
      const replies = saved.filter((entry) => entry.type === "model").length;
      const probes = saved.filter((entry) => entry.type === "probe").length;
      const provider = scriptedModel({ turns: replies < turns.length ? turns.slice(replies) : ["never asked for"] });
      const again = world();
      const where = `after ${kept} steps${torn ? " and half a line" : ""}`;
      assert.equal(render(await review(again.comparison, "text", { provider, log: new RunLog(file) })), expected, where);
      assert.equal(provider.requests.length, turns.length - replies, `model calls ${where}`);
      assert.equal(again.ran.length, 3 - probes, `probes ${where}`);
      assert.equal(readFileSync(file, "utf8").trimEnd().split("\n").length, lines.length, `saved steps ${where}`);
    }
  }
});

test("a review that a broken sandbox stopped can be resumed", async () => {
  const file = join(folder, "sandbox.jsonl");
  const broken = world();
  broken.comparison.prove = async () => { throw new Error("Sandbox failed: no docker"); };
  await assert.rejects(review(broken.comparison, "text", { provider: scriptedModel({ turns }), log: new RunLog(file) }), /no docker/);
  const result = await review(world().comparison, "text", { provider: scriptedModel({ turns: turns.slice(2) }), log: new RunLog(file) });
  assert.deepEqual([result.finished, result.findings.length], [true, 1]);
});

const start: RunStart = { title: "t", repo: "/r", baseSha: "a".repeat(40), headSha: "b".repeat(40), description: "d", project: "p", decisions: [], model: "m", agent: "v" };
test("resume picks the newest unfinished review", () => {
  const root = join(folder, "runs");
  assert.throws(() => RunFolder.open(root), /No unfinished review/);
  const one = RunFolder.create(root, start);
  one.finish({}, "report");
  assert.throws(() => RunFolder.open(root), /No unfinished review/);
  assert.equal(RunFolder.open(root, one.id).report, "report");
  assert.throws(() => RunFolder.open(root, "../runs"), /No review/);
});
test("two processes can't work on one review, but a dead one's lock is ignored", () => {
  const run = RunFolder.create(join(folder, "locks"), start);
  writeFileSync(join(run.path, "lock"), String(process.ppid));
  assert.throws(() => run.lock(), /still running/);
  writeFileSync(join(run.path, "lock"), "2147483646");
  run.lock()();
});
test("pull request links", () => {
  assert.deepEqual(parsePullRequest("https://github.com/pytoolz/toolz/pull/12/files"), { owner: "pytoolz", repo: "toolz", number: 12 });
  for (const bad of ["/home/me/repo", "https://github.com/a/b", "https://evil.com/github.com/a/b/pull/1", "https://github.com/a/../pull/1"]) assert.equal(parsePullRequest(bad), undefined, bad);
});
