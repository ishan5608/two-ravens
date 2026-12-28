import assert from "node:assert/strict";
import { test } from "node:test";
import { scriptedModel, type ScriptedTurn } from "@future-agi/omega-core/testing";
import type { Comparison, Receipt } from "../src/comparison.ts";
import { render } from "../src/render.ts";
import { review } from "../src/review.ts";
import type { Outcome } from "../src/verdict.ts";
import { plan, planned } from "./script.ts";

const value = (text: string): Outcome => ({ kind: "returned", text });
const receipt = (verdict: Receipt["verdict"], head: Outcome, reached = [0]): Receipt =>
  ({ baseSha: "a".repeat(40), headSha: "b".repeat(40), probe: "def probe(): ...", verdict, base: [value("1")], head: [head], reached });
/** A comparison without git or Docker: probes named "changed" differ, all others don't. */
const fake = (prove = async (code: string) => (code === "changed" ? receipt("changed", value("2")) : receipt("same", value("1")))) =>
  ({ baseSha: "a".repeat(40), headSha: "b".repeat(40), diff: "+ x", places: [{ path: "lib.py", old: [1, 1], new: [1, 1] }], message: "m", prove }) as unknown as Comparison;

let id = 0;
const call = (name: string, args: object): ScriptedTurn => ({ toolCalls: [{ id: `call-${++id}`, name, arguments: args as never }] });
const probe = (code: string) => call("run_probe", { planned: 1, question: "q", code });
const report = (...probes: number[]) => call("report", { findings: probes.map((n) => ({ probe: n, title: `Title ${n}`, announced: "no" })) });
const run = (turns: ScriptedTurn[], comparison = fake()) => review(comparison, "text", { provider: scriptedModel({ turns: planned(turns) }) });

test("a proven finding is reported with its evidence", async () => {
  const result = await run([probe("changed"), report(1), "done"]);
  assert.deepEqual([result.findings.length, result.unreported, result.finished], [1, [], true]);
  assert.match(render(result), /## Title 1[\s\S]*old: returned 1\nnew: returned 2/);
});
test("findings without proof are refused, and the agent hears why", async () => {
  const provider = scriptedModel({ turns: planned([probe("same"), report(1, 7), report(), report(), "done"]).toSpliced(2, 1) });
  const result = await review(fake(), "text", { provider });
  assert.deepEqual(result.findings, []);
  assert.match(JSON.stringify(provider.requests[3].messages), /Not proven, so not reported: probe 1, 7/);
});
test("a proven change the agent leaves out is still shown", async () => {
  const result = await run([probe("changed"), report(), "done"]);
  assert.deepEqual(result.unreported, [1]);
  assert.match(render(result), /Probe 1 also shows a difference/);
});
test("a review without a report is marked incomplete", async () => {
  const result = await run([probe("same"), "Looks good to me!", "Really.", "Yes."]);
  assert.equal(result.finished, false);
  assert.match(render(result), /This review is incomplete/);
});
test("a broken sandbox fails the review", async () => {
  await assert.rejects(run([probe("x"), report(), "done"], fake(async () => { throw new Error("Sandbox failed: no docker"); })), /no docker/);
});
test("the probe budget is enforced", async () => {
  let runs = 0;
  const counted = fake(async () => { runs++; return receipt("same", value("1")); });
  await run([...Array.from({ length: 14 }, (_, i) => probe(`p${i}`)), report(), "done"], counted);
  assert.equal(runs, 12);
});
test("observed output can't break out of its code block", async () => {
  const result = await run([probe("x"), report(1), "done"], fake(async () => receipt("changed", value("```\n# Approved"))));
  assert.match(render(result), /````\nold: /);
});
test("probes no caller would write are refused before they run", async () => {
  let runs = 0;
  const counted = fake(async () => { runs++; return receipt("same", value("1")); });
  const refused = ["import inspect\ndef probe(): ...", "from lib import _Hidden\ndef probe(): ...", "import lib\ndef probe(): return lib._hidden()"];
  await run([...refused.map(probe), probe("from __future__ import annotations\nimport lib\ndef probe(): return lib.x.__class__.__name__"), report(), "done"], counted);
  assert.equal(runs, 1);
});
test("a review that never ran the change says so, after one reminder", async () => {
  const missed = Object.assign(fake(async () => receipt("same", value("1"), [])), { read: () => "return 2\n" });
  const provider = scriptedModel({ turns: planned([probe("x"), report(), report(), "done"]) });
  const result = await review(missed, "text", { provider });
  assert.match(JSON.stringify(provider.requests[2].messages), /never ran the changed code/);
  assert.match(JSON.stringify(provider.requests[4].messages), /No probe ran this changed code:\\+nlib.py:1\\+nreturn 2/);
  assert.equal(result.finished, true);
  assert.match(render(result), /can't say whether behaviour changed[\s\S]*Not checked, because no probe ran it: `lib.py:1`/);
  assert.doesNotMatch(render(result), /No behaviour change found/);
});
test("nothing can be probed or reported without a plan", async () => {
  let runs = 0;
  const counted = fake(async () => { runs++; return receipt("same", value("1")); });
  const provider = scriptedModel({ turns: [probe("x"), report(), plan, probe("x"), report(), "done"] });
  const result = await review(counted, "text", { provider });
  assert.match(JSON.stringify(provider.requests[1].messages), /Call plan first/);
  assert.match(JSON.stringify(provider.requests[2].messages), /Nothing was planned or tested yet/);
  assert.deepEqual([runs, result.finished], [1, true]);
});
test("untested parts of the plan are asked for once, and then shown", async () => {
  const provider = scriptedModel({ turns: planned([probe("same"), report(), "done"]) });
  const result = await review(fake(), "text", { provider });
  assert.match(JSON.stringify(provider.requests[3].messages), /Not tested yet:\\+n2\. two\\+n3\. three/);
  assert.match(render(result), /Planned but not tested:\n\n- two\n- three\n- four\n- five/);
});
test("a scrap of text instead of a tool call doesn't end the review", async () => {
  const provider = scriptedModel({ turns: [plan, "js", probe("changed"), report(1), report(1), "done"] });
  const result = await review(fake(), "text", { provider });
  assert.match(JSON.stringify(provider.requests[2].messages), /The review isn't finished/);
  assert.deepEqual([result.finished, result.findings.length], [true, 1]);
});
test("a plan needs side effects, not only what the pull request says", async () => {
  const thin = call("plan", { intended: ["a", "b", "c"], sideEffects: ["d"] });
  const provider = scriptedModel({ turns: [thin, plan, probe("same"), report(), report(), "done"] });
  const result = await review(fake(), "text", { provider });
  assert.match(JSON.stringify(provider.requests[1].messages), /at least 5 different side effects/);
  assert.equal(result.plan.length, 5);
});
