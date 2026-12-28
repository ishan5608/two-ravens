import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { scriptedModel } from "@future-agi/omega-core/testing";
import type { Comparison, Receipt } from "../src/comparison.ts";
import { render } from "../src/render.ts";
import { review } from "../src/review.ts";
import { RunLog } from "../src/runlog.ts";
import { futureAgiChecker, type WordingChecker } from "../src/wording.ts";
import { planned } from "./script.ts";

const folder = mkdtempSync(join(tmpdir(), "two-ravens-wording-"));
after(() => rmSync(folder, { recursive: true, force: true }));
const receipt: Receipt = { baseSha: "a", headSha: "b", probe: "p", verdict: "changed", base: [{ kind: "returned", text: "1" }], head: [{ kind: "returned", text: "2" }], reached: [0] };
const comparison = { baseSha: "a", headSha: "b", diff: "+ x", places: [{ path: "lib.py", old: [1, 1], new: [1, 1] }], message: "m", prove: async () => receipt } as unknown as Comparison;
const script = (...titles: string[]) => scriptedModel({ turns: planned([{ toolCalls: [{ id: "p", name: "run_probe", arguments: { planned: 1, question: "q", code: "p" } }] }, ...titles.map((title, i) => ({ toolCalls: [{ id: `r${i}`, name: "report", arguments: { findings: [{ probe: 1, title, announced: "no" }] } as never }] })), "done"]) });
const checker = (asked: string[] = []): WordingChecker => async (title) => (asked.push(title), title.includes("wrong") ? { passed: false, reason: "The new result is 2" } : { passed: true, reason: "" });

test("a title its evidence contradicts goes back to the agent with the reason", async () => {
  const provider = script("wrong", "Returns 2");
  const result = await review(comparison, "t", { provider, checkWording: checker() });
  assert.match(JSON.stringify(provider.requests[4].messages), /probe 1: The new result is 2/);
  assert.deepEqual([result.findings[0].title, result.findings[0].wording], ["Returns 2", "supported"]);
});
test("a title that is still wrong is removed, and the proven change stays", async () => {
  const text = render(await review(comparison, "t", { provider: script("wrong", "wrong again"), checkWording: checker() }));
  assert.match(text, /Probe 1 gives a different result[\s\S]*didn't match the evidence[\s\S]*new: returned 2/);
  assert.doesNotMatch(text, /wrong again/);
});
test("no answer is shown as unchecked, not as checked", async () => {
  const text = render(await review(comparison, "t", { provider: script("Returns 2"), checkWording: async () => ({ reason: "down" }) }));
  assert.match(text, /could not be checked/);
});
test("a resumed review doesn't pay for the same check twice", async () => {
  const file = join(folder, "log.jsonl");
  const first: string[] = [];
  await review(comparison, "t", { provider: script("wrong", "Returns 2"), checkWording: checker(first), log: new RunLog(file) });
  const second: string[] = [];
  const again = await review(comparison, "t", { provider: script("never asked for"), checkWording: checker(second), log: new RunLog(file) });
  assert.deepEqual([first.length, second.length, again.findings[0].title], [2, 0, "Returns 2"]);
});
test("reads Future AGI's answer, and never takes an error for a pass", async () => {
  const replies: [number, unknown][] = [[200, { result: [{ evaluations: [{ output: "Failed", reason: "no" }] }] }], [401, {}], [401, {}], [200, { result: [] }], [200, { result: [{ evaluations: [{ output: "Passed" }] }] }]];
  const server = createServer((_, response) => { const [status, body] = replies.shift()!; response.writeHead(status).end(JSON.stringify(body)); }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const check = futureAgiChecker({ FI_API_KEY: "k", FI_SECRET_KEY: "s", FI_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })!;
  assert.deepEqual(await check("t", receipt), { passed: false, reason: "no" });
  assert.deepEqual(await check("t", receipt), { reason: "Future AGI answered 401" });
  assert.equal((await check("t", receipt)).passed, true);
  server.close();
  assert.equal(futureAgiChecker({}), undefined);
});
