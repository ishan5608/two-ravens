import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { votesOnce, paidJudge, paidScout, scout, scoutSettings, spent, withJudge, type ScoutSettings } from "../src/scout.ts";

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
  assert.equal(spent(one.costs).toFixed(2), "0.71");
  // One request of Dec 30 to each model, with what Lyzr's dashboard says it cost.
  for (const [model, prompt_tokens, completion_tokens, credits] of [["sonnet", 4604, 3117, 0.4138], ["haiku", 3524, 19523, 0.1111]] as const) {
    const known = { ...settings(reply({ response: "```python\nINPUTS = [1]\ndef run(x):\n    return x\n```", prompt_tokens, completion_tokens })), model };
    await scout("m", known);
    assert.ok(Math.abs(spent(known.costs) - credits) < 0.001, `${model}: ${spent(known.costs)}`);
  }
  assert.doesNotMatch(readFileSync(one.costs, "utf8"), /secret-key/);
});
test("beyond the limit nothing is sent, and refused requests count as paid", async () => {
  let sent = 0;
  const one = settings((async () => { sent++; return new Response("no", { status: 500 }); }) as unknown as typeof fetch, 2);
  await assert.rejects(scout("m", one), /refused \(500\)/);
  assert.equal(spent(one.costs), 0.01);
  writeFileSync(one.costs, '{"usd": 0.7}\n');
  await assert.rejects(scout("m", one), /limit of 2 credits/);
  assert.equal(sent, 1);
});
test("only the judging agents ask the paid model, and the free ones step in when it can't", async () => {
  assert.equal(paidJudge({ TWO_RAVENS_SCOUT: "a", LYZR_API_KEY: "k" }), undefined);
  const env = { TWO_RAVENS_SCOUT: "a", LYZR_API_KEY: "k", TWO_RAVENS_JUDGE: "1" };
  assert.deepEqual([votesOnce(paidJudge(env)), votesOnce(paidJudge({ ...env, TWO_RAVENS_SCOUT_MODEL: "haiku" })), votesOnce(paidJudge({}))], [true, false, false]);
  const judgesOnly = { ...env, TWO_RAVENS_JUDGE: "only" };
  assert.deepEqual([paidScout(env)?.agent, paidScout(judgesOnly), paidJudge(judgesOnly)?.agent], ["a", undefined, "a"]);
  const free = { id: "free", supports: ["text" as const], generate: async (_request: unknown) => ({ content: "free" }) };
  const ask = async (send: typeof fetch, agent: string) => (await withJudge(free, settings(send)).generate({ model: "m", messages: [{ role: "user", content: "q" }], agent: { id: agent } } as never)).content;
  const paid = reply({ response: "paid¤n" });
  assert.deepEqual([await ask(paid, "muninn-fit"), await ask(paid, "muninn-judge"), await ask(paid, "muninn-heard"), await ask(paid, "huginn-values"), await ask(reply({}, 500), "muninn-fit")], ["paid\\n", "paid\\n", "paid\\n", "free", "free"]);
});
