import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ModelProvider } from "@future-agi/omega-core";
import { scriptedModel } from "@future-agi/omega-core/testing";
import type { Comparison, Receipt } from "../src/comparison.ts";
import { decide } from "../src/decide.ts";
import { Decisions } from "../src/memory.ts";
import { render } from "../src/render.ts";
import { review } from "../src/review.ts";
import { RunFolder } from "../src/runlog.ts";
import { planned } from "./script.ts";

const folder = mkdtempSync(join(tmpdir(), "two-ravens-decide-"));
after(() => rmSync(folder, { recursive: true, force: true }));
const prove = async (code: string): Promise<Receipt> => ({ baseSha: "a", headSha: "b", probe: code, verdict: "changed", base: [{ kind: "returned", text: "1" }], head: [{ kind: "returned", text: "2" }], reached: [0] });
const comparison = { baseSha: "a", headSha: "b", diff: "+ x", places: [{ path: "lib.py", old: [1, 1], new: [1, 1] }], message: "m", prove } as unknown as Comparison;
const probe = (id: string) => ({ id, name: "run_probe", arguments: { planned: 1, question: "q", code: id } });
const script = (...findings: object[]) => scriptedModel({ turns: planned([{ toolCalls: [probe("p1"), probe("p2")] }, ...findings.map((list, i) => ({ toolCalls: [{ id: `r${i}`, name: "report", arguments: { findings: list } as never }] })), "done"], "last") });
const finding = (n: number, more = {}) => ({ probe: n, title: `Title ${n}`, announced: "no", ...more });
const run = () => RunFolder.create(join(folder, "runs"), { title: "t", repo: "/r", baseSha: "a", headSha: "b", description: "d", project: "o/r", decisions: [], model: "m", agent: "v" });
const answers = (...list: string[]) => async () => list.shift() ?? assert.fail("asked too often");

test("only approved findings are posted, and only after a yes", async () => {
  const result = await review(comparison, "text", { provider: script([finding(1), finding(2)]) });
  const pull = { owner: "o", repo: "r", number: 1 };
  const posted: string[] = [];
  const post = async (_: unknown, body: string) => (posted.push(body), "link");
  const store = new Decisions(join(folder, "one.json"), "o/r");
  await decide(run(), result, store, pull, answers("c", "s", "no"), post);
  assert.deepEqual(posted, []);
  await decide(run(), result, store, pull, answers("?", "c", "i", "It was a bug.", "yes"), post);
  assert.equal(posted.length, 1);
  assert.match(posted[0], /Title 1/);
  assert.doesNotMatch(posted[0], /Title 2|Probe 2/);
  assert.deepEqual((await store.list()).map(({ text }) => text), ["Intended: Title 2 Reason: It was a bug."]);
});
test("decisions stay on disk, belong to one project and can be forgotten", async () => {
  const file = join(folder, "two.json");
  await new Decisions(file, "a/a").add("Error text isn't API");
  const again = new Decisions(file, "a/a");
  assert.equal((await again.list()).length, 1);
  assert.deepEqual(await new Decisions(file, "b/b").list(), []);
  await again.forget((await again.list())[0].id);
  assert.deepEqual(await new Decisions(file, "a/a").list(), []);
});
test("a remembered decision moves a finding down, but never hides it", async () => {
  const provider = script([finding(1, { decision: 7 })], [finding(1, { decision: 1 }), finding(2)]);
  const result = await review(comparison, "text", { provider, decisions: ["Intended: ones may become twos"] });
  assert.match(JSON.stringify(provider.requests[0].messages), /1\. Intended: ones may become twos/);
  assert.match(JSON.stringify(provider.requests[4].messages), /There is no decision 7/);
  assert.match(render(result), /## Title 2[\s\S]*## Covered by an earlier decision: Title 1\n\nThe decision: Intended: ones may become twos[\s\S]*returned 2/);
});
test("a short outage is waited out, a used-up daily limit is not", async () => {
  const flaky = (message: string, times: number): ModelProvider & { calls: number } => {
    const inner = script([finding(1), finding(2)]);
    return { id: inner.id, supports: inner.supports, calls: 0, async generate(request) { if (++this.calls <= times) throw new Error(message); return inner.generate(request); } };
  };
  assert.equal((await review(comparison, "text", { provider: flaky("fetch failed", 2), waits: [1, 1] })).finished, true);
  await assert.rejects(review(comparison, "text", { provider: flaky("fetch failed", 9), waits: [1, 1] }), /fetch failed/);
  const daily = flaky("429 GenerateRequestsPerDayPerProject", 9);
  await assert.rejects(review(comparison, "text", { provider: daily, waits: [1, 1] }), /PerDay/);
  assert.equal(daily.calls, 1);
});
