/** Blind test: the agent gets a real pull request and nothing else. The expected answer stays in this file's checks. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Comparison } from "./comparison.ts";
import { loadEnv } from "./env.ts";
import { render } from "./render.ts";
import { review, type Review } from "./review.ts";

interface BlindCase { id: string; commit: string; expect: "regression" | "clean"; repairedBy?: string }

loadEnv();
const repo = process.env.TWO_RAVENS_TARGET;
if (!repo) throw new Error("Set TWO_RAVENS_TARGET to a clone of ishan5608/boltons-nightcrew");
const all = JSON.parse(readFileSync(new URL("../cases/blind.json", import.meta.url), "utf8")) as BlindCase[];
const repeats = Number(process.env.REPEATS ?? 1);
const wanted = process.argv.slice(2);
const chosen = wanted.length > 0 ? all.filter((item) => wanted.includes(item.id)) : all;
const jobs = Array.from({ length: repeats }, (_, i) => chosen.map((item) => ({ item, name: `${item.id}-${i + 1}` }))).flat();

/**
 * A regression is found when the agent reported a change it didn't call announced, and the later repair brings that
 * probe's old result back. This doesn't depend on how the agent worded it or which symptom it found.
 */
async function score(item: BlindCase, result: Review): Promise<"ok" | "WRONG" | "UNCHECKED"> {
  if (!result.finished) return "WRONG";
  if (item.expect === "clean") {
    if (result.receipts.some((receipt) => receipt.verdict === "changed")) return "WRONG";
    // Finding nothing is only right if the agent looked: some probe must have run the changed code.
    return result.receipts.some((receipt) => receipt.reached.length > 0) ? "ok" : "UNCHECKED";
  }
  const repaired = new Comparison(repo!, `${item.commit}^`, item.repairedBy!);
  try {
    for (const finding of result.findings) {
      if (finding.announced === "yes") continue;
      if ((await repaired.prove(result.receipts[finding.probe - 1].probe)).verdict === "same") return "ok";
    }
    return "WRONG";
  } finally {
    repaired.close();
  }
}

const folder = new URL(`../reviews/${new Date().toISOString().replace(/[:.]/g, "-")}/`, import.meta.url);
mkdirSync(folder, { recursive: true });
let right = 0;

async function check({ item, name }: (typeof jobs)[number]): Promise<void> {
  const comparison = new Comparison(repo!, `${item.commit}^`, item.commit);
  const start = Date.now();
  try {
    const result = await review(comparison, comparison.message, { model: process.env.TWO_RAVENS_MODEL });
    const outcome = await score(item, result);
    if (outcome === "ok") right++;
    writeFileSync(new URL(`${name}.json`, folder), JSON.stringify(result, null, 2));
    writeFileSync(new URL(`${name}.md`, folder), render(result));
    console.log(`${outcome.padEnd(9)} ${name} (${item.expect}): ${result.findings.length} reported, ${result.unreported.length} unexplained, ${result.receipts.length} probes, ${comparison.places.length - result.unreached.length}/${comparison.places.length} places run, ${result.modelCalls} model calls, ${result.tokens} tokens, ${Math.round((Date.now() - start) / 1000)} s`);
  } catch (error) {
    console.log(`ERROR ${name}: ${(error instanceof Error ? error.message : String(error)).match(/GenerateRequests\w+|GenerateContent\w+/)?.[0] ?? String(error).slice(0, 300)}`);
  } finally {
    comparison.close();
  }
}

// Two reviews at a time: more would hit the free tier's limit of 15 requests a minute.
const queue = [...jobs];
await Promise.all([0, 1].map(async () => {
  for (let job = queue.shift(); job; job = queue.shift()) await check(job);
}));
console.log(`\n${right} of ${jobs.length} right. Reviews: ${folder.pathname}`);
process.exitCode = right === jobs.length ? 0 : 1;
