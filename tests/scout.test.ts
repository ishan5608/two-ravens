import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { paidJudge, scout, scoutSettings, spent, withJudge, type ScoutSettings } from "../src/scout.ts";

const settings = (send: typeof fetch, limit = 10): ScoutSettings => ({ agent: "a", key: "secret-key", limit, costs: join(mkdtempSync(join(tmpdir(), "two-ravens-scout-")), "costs.jsonl"), send });
const reply = (body: object, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

test("nobody pays by accident: the paid search needs its own switch and a key", () => {
  assert.equal(scoutSettings({ LYZR_API_KEY: "k" }), undefined);
  assert.equal(scoutSettings({ TWO_RAVENS_SCOUT: "a" }), undefined);
  assert.equal(scoutSettings({ TWO_RAVENS_SCOUT: "a", LYZR_API_KEY: "k" })?.limit, 10);
});
test("trials get their backslashes back, and the cost is written down without the key", async () => {
  const one = settings(reply({ response: "### lines\n```python\nINPUTS = ['a¤nb']\ndef run(x):\n    return x\n```", prompt_tokens: 10_000, completion_tokens: 5000 }));
  assert.deepEqual(await scout("m", one), [{ name: "lines", code: "INPUTS = ['a\\nb']\ndef run(x):\n    return x" }]);
  assert.equal(spent(one.costs).toFixed(2), "0.13");
  assert.doesNotMatch(readFileSync(one.costs, "utf8"), /secret-key/);
});
test("beyond the limit nothing is sent, and refused requests count as paid", async () => {
  let sent = 0;
  const one = settings((async () => { sent++; return new Response("no", { status: 500 }); }) as unknown as typeof fetch, 1);
  await assert.rejects(scout("m", one), /refused \(500\)/);
  assert.equal(spent(one.costs), 0.06);
  writeFileSync(one.costs, '{"usd": 0.7}\n');
  await assert.rejects(scout("m", one), /limit of \$1/);
  assert.equal(sent, 1);
});
test("only the judging agents ask the paid model, and the free ones step in when it can't", async () => {
  assert.equal(paidJudge({ TWO_RAVENS_SCOUT: "a", LYZR_API_KEY: "k" }), undefined);
  const free = { id: "free", supports: ["text" as const], generate: async (_request: unknown) => ({ content: "free" }) };
  const ask = async (send: typeof fetch, agent: string) => (await withJudge(free, settings(send)).generate({ model: "m", messages: [{ role: "user", content: "q" }], agent: { id: agent } } as never)).content;
  const paid = reply({ response: "paid¤n" });
  assert.deepEqual([await ask(paid, "muninn-fit"), await ask(paid, "muninn-judge"), await ask(paid, "huginn-values"), await ask(reply({}, 500), "muninn-fit")], ["paid\\n", "paid\\n", "free", "free"]);
});
