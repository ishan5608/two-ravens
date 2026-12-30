import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ModelProvider, ModelRequest } from "@future-agi/omega-core";
import { createLadder } from "../src/model.ts";
import { Traffic, roomFor, nextPacificMidnight, type Lane } from "../src/traffic.ts";

const root = mkdtempSync(join(tmpdir(), "traffic-"));
after(() => rmSync(root, { recursive: true, force: true }));
let files = 0;
const file = () => join(root, `${++files}.json`);
const wide: Lane = { model: "google:wide", rpm: 3, tpm: 100_000, largest: 50_000 };
const narrow: Lane = { model: "groq:narrow", rpm: 10, tpm: 8000, rpd: 4, largest: 7000 };

test("small questions go to the narrow model, large ones to the wide one, and no limit is passed", () => {
  let now = 1_800_000_000_000;
  const traffic = new Traffic(file(), [wide, narrow], () => now);
  assert.equal(traffic.book(5000)!.model, narrow.model);
  // Its tokens of this minute are nearly used, so the next one goes elsewhere at once instead of waiting.
  assert.equal(traffic.book(5000)!.model, wide.model);
  assert.equal(traffic.book(20_000)!.model, wide.model);
  assert.equal(traffic.book(20_000)!.model, wide.model);
  assert.deepEqual([traffic.book(20_000)!.at - now, traffic.book(60_000)], [61_000, undefined]);
  now += 200_000;
  for (let i = 0; i < 3; i++, now += 62_000) assert.equal(traffic.book(5000)!.model, narrow.model);
  assert.equal(traffic.book(5000)!.model, wide.model, "four requests a day are over");
  now += 25 * 3_600_000;
  assert.equal(traffic.book(5000)!.model, narrow.model);
});
test("what a question really cost counts, not the estimate, and a cancelled one costs nothing", () => {
  const traffic = new Traffic(file(), [narrow], () => 1_800_000_000_000);
  const first = traffic.book(5000)!;
  traffic.settle(first.model, first.id, 1000);
  const second = traffic.book(6000)!;
  assert.equal(second.at, 1_800_000_000_000);
  traffic.cancel(second.model, second.id);
  assert.deepEqual([4000, 5700].map((size) => roomFor({ ...narrow, answer: 3200 }, size)), [3200, 2300]);
  assert.deepEqual(traffic.overview().map(({ requests, tokens }) => [requests, tokens]), [[1, 1000]]);
});
test("models of one account share its limits", () => {
  const now = 1_800_000_000_000;
  const traffic = new Traffic(file(), ["or:a", "or:b"].map((model) => ({ model, pool: "or", rpm: 10, tpm: 1e6, rpd: 2, largest: 1e5 })), () => now);
  assert.deepEqual([traffic.book(10)!.at, traffic.book(10, new Set(["or:a"]))!.at], [now, now]);
  assert.ok(traffic.book(10)!.at > now + 23 * 3_600_000);
});
test("Google's day ends at midnight in California, in winter and in summer", () => {
  assert.equal(new Date(nextPacificMidnight(Date.parse("2026-12-29T16:30:00Z"))).toISOString(), "2026-12-30T08:00:00.000Z");
  assert.equal(new Date(nextPacificMidnight(Date.parse("2026-07-01T07:00:00Z"))).toISOString(), "2026-07-02T07:00:00.000Z");
});
test("several processes share one logbook without losing an entry", async () => {
  const book = file();
  const code = `import { Traffic } from ${JSON.stringify(new URL("../src/traffic.ts", import.meta.url).href)}; const t = new Traffic(${JSON.stringify(book)}, [{ model: "a", rpm: 1000, tpm: 1e9, largest: 1e6 }]); for (let i = 0; i < 25; i++) t.book(10);`;
  await Promise.all([1, 2, 3, 4].map(() => new Promise<void>((resolve, reject) => spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: "inherit" }).on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`exit ${code}`)))))));
  assert.equal(new Traffic(book, [{ model: "a", rpm: 1, tpm: 1, largest: 1 }]).overview()[0].requests, 100);
});

const failing = (message: string, status: number, retryAfterMs?: number) => Object.assign(new Error(message), { status, retryAfterMs });
const provider = (id: string, answer: () => Promise<{ content: string }>): ModelProvider => ({ id, supports: ["text"], generate: answer });
const question = { messages: [{ role: "user" as const, content: "Hello" }] } as unknown as ModelRequest;
test("a model that refuses is passed over, for as long as it says", async () => {
  const lanes = ["day:used", "key:locked", "small:one", "good:one"].map((model): Lane => ({ model, rpm: 10, tpm: 100_000, largest: 50_000 }));
  const traffic = new Traffic(file(), lanes);
  const errors: Record<string, Error> = { "day:used": failing("429 GenerateRequestsPerDayPerProject", 429), "key:locked": failing("402 You need a subscription", 402), "small:one": failing("413 Request too large", 413) };
  const asked: string[] = [];
  const ladder = createLadder(undefined, traffic, (model) => provider(model, async () => { asked.push(model); if (errors[model]) throw errors[model]; return { content: "Hi" }; }));
  assert.equal((await ladder.generate(question)).content, "Hi");
  await ladder.generate(question);
  assert.deepEqual(asked, ["day:used", "key:locked", "small:one", "good:one", "small:one", "good:one"]);
  assert.deepEqual(ladder.answered, { "good:one": 2 });
  assert.equal(traffic.overview()[0].free, nextPacificMidnight());
  assert.deepEqual(traffic.overview().map(({ requests }) => requests), [0, 0, 0, 2], "refusals don't count");
});
test("a busy model rests twice as long after every refusal", async () => {
  const traffic = new Traffic(file(), [{ ...wide, model: "busy:one" }, { ...wide, model: "good:one", rpm: 100 }]);
  const ladder = createLadder(undefined, traffic, (model) => provider(model, async () => { if (model === "busy:one") throw failing("429 try later", 429, 1000); return { content: "Hi" }; }));
  const rests: number[] = [];
  for (let i = 0; i < 4; i++) {
    await ladder.generate(question);
    rests.push(Math.round((traffic.overview()[0].free - Date.now() - 500) / 5000) * 5);
    traffic.close("busy:one", 0, "");
  }
  assert.deepEqual(rests, [15, 30, 60, 120]);
});
test("a model for trials only is never asked to judge", async () => {
  const lanes: Lane[] = [{ ...narrow, onlyTrials: true }, wide];
  const ladder = createLadder(undefined, new Traffic(file(), lanes), (model) => provider(model, async () => ({ content: model })));
  const ask = async (id: string) => (await ladder.generate({ ...question, agent: { id } } as unknown as ModelRequest)).content;
  assert.deepEqual([await ask("huginn-values"), await ask("muninn-judge"), await ask("muninn-reads"), await ask("muninn-promises")], [narrow.model, wide.model, wide.model, narrow.model]);
});
test("the likeliest breaks are a question for strong models only, and they still help the others out", async () => {
  const strong: Lane = { model: "strong:one", rpm: 10, tpm: 1e6, largest: 1e5, strong: true };
  const ask = async (lanes: Lane[], id: string) => (await createLadder(undefined, new Traffic(file(), lanes), (model) => provider(model, async () => ({ content: model }))).generate({ ...question, agent: { id } } as unknown as ModelRequest)).content;
  assert.deepEqual([await ask([wide, strong], "huginn-scout"), await ask([wide, strong], "muninn-judge"), await ask([strong], "muninn-judge")], ["strong:one", wide.model, "strong:one"]);
  await assert.rejects(ask([wide], "huginn-scout"));
});
test("the few requests of strong models are kept for the likeliest breaks, until nobody else can answer", async () => {
  const strong: Lane = { model: "strong:one", rpm: 10, tpm: 1e6, largest: 1e5, strong: true };
  const ask = async (restMs: number) => {
    const traffic = new Traffic(file(), [{ ...wide, rpm: 100 }, strong]);
    traffic.close(wide.model, Date.now() + restMs, "busy");
    return (await createLadder(undefined, traffic, (model) => provider(model, async () => ({ content: model }))).generate({ ...question, agent: { id: "muninn-judge" } } as unknown as ModelRequest)).content;
  };
  assert.equal(await ask(4000), wide.model, "a short rest is worth waiting for");
  assert.equal(await ask(3_600_000), "strong:one");
});
test("when every model is used up, it says when to go on", async () => {
  const until = Date.now() + 3 * 3_600_000;
  const lanes: Lane[] = [{ model: "a:one", rpm: 10, tpm: 1e6, largest: 1e5 }, { model: "b:two", rpm: 10, tpm: 1e6, largest: 1e5 }];
  const ladder = createLadder(undefined, new Traffic(file(), lanes), (model) => provider(model, async () => { throw failing("429 requests per day (RPD)", 429, until - Date.now() + (model === "a:one" ? 0 : 60_000)); }));
  await assert.rejects(ladder.generate(question), (error: Error) => {
    const said = Date.parse(/PerDay\)\. Go on after (\S+Z)\./.exec(error.message)?.[1] ?? "");
    return Math.abs(said - until) < 5000;
  });
});
