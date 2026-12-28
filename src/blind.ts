/** Blind test: the agent gets a real pull request and nothing else. What to expect stays in cases/blind.json. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { closeFutureAgiTracing } from "@future-agi/omega-core";
import { Comparison } from "./comparison.ts";
import { loadEnv } from "./env.ts";
import { explain } from "./errors.ts";
import { render } from "./render.ts";
import { review, type Review } from "./review.ts";
import { futureAgiChecker } from "./wording.ts";
import { RunLog } from "./runlog.ts";
import { scoreOf, type BlindCase } from "./score.ts";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { split: { type: "string", default: "dev" }, repeats: { type: "string", default: "1" }, fetch: { type: "boolean", default: false }, continue: { type: "string" } } });
const corpus = process.env.TWO_RAVENS_CORPUS ?? fileURLToPath(new URL("../corpus/repos/", import.meta.url));
const all = JSON.parse(readFileSync(new URL("../cases/blind.json", import.meta.url), "utf8")) as BlindCase[];

// Naming a held-out case is not enough: looking at them while improving the agent would spoil the score.
const chosen = all.filter((item) => item.split === values.split && (positionals.length === 0 || positionals.includes(item.id)));
if (chosen.length === 0) throw new Error(`No such case in split "${values.split}". Splits: ${[...new Set(all.map((item) => item.split))].join(", ")}`);

function repoOf(item: BlindCase): string {
  const folder = `${corpus.replace(/\/$/, "")}/${item.project.split("/")[1]}.git`;
  if (!existsSync(folder)) {
    mkdirSync(corpus, { recursive: true });
    execFileSync("git", ["clone", "-q", "--bare", `https://github.com/${item.project}.git`, folder], { stdio: "inherit" });
  }
  return folder;
}
for (const item of chosen) repoOf(item);
if (values.fetch) process.exit();

loadEnv();
// --continue <folder name> finishes a run that errors or a stop cut short. Saved steps are not paid for again.
const folder = new URL(`../reviews/${values.continue ?? `${values.split}-${new Date().toISOString().replace(/[:.]/g, "-")}`}/`, import.meta.url);
mkdirSync(folder, { recursive: true });
const results: { id: string; kind: string; score: string }[] = [];

/** Whether the project's later fix brings the old result of this probe back. Then the probe is about the known break. */
async function isKnownBreak(item: BlindCase, probe: string): Promise<boolean> {
  const repaired = new Comparison(repoOf(item), `${item.commit}^1`, item.repairedBy!);
  try {
    return (await repaired.prove(probe)).verdict === "same";
  } finally {
    repaired.close();
  }
}

async function check(item: BlindCase, name: string): Promise<void> {
  const comparison = new Comparison(repoOf(item), `${item.commit}^1`, item.commit);
  const start = Date.now();
  let score = "ERROR";
  let detail: string;
  try {
    const result: Review = await review(comparison, comparison.message, { model: process.env.TWO_RAVENS_MODEL, checkWording: futureAgiChecker(), log: new RunLog(fileURLToPath(new URL(`${name}.steps.jsonl`, folder))) });
    writeFileSync(new URL(`${name}.json`, folder), JSON.stringify(result, null, 2));
    writeFileSync(new URL(`${name}.md`, folder), render(result));
    score = await scoreOf(item, result, (probe) => isKnownBreak(item, probe));
    detail = `${result.findings.length} reported, ${result.unreported.length} unexplained, ${result.receipts.length} probes, ${comparison.places.length - result.unreached.length}/${comparison.places.length} places run, ${result.modelCalls} model calls, ${result.tokens} tokens`;
  } catch (error) {
    detail = explain(error).slice(0, 200);
  } finally {
    comparison.close();
  }
  results.push({ id: item.id, kind: item.kind, score });
  console.log(`${score.padEnd(11)} ${name} (${item.kind}): ${detail}, ${Math.round((Date.now() - start) / 1000)} s`);
}

// Two reviews at a time: more would hit the free tier's limit of 15 requests a minute.
const queue = Array.from({ length: Number(values.repeats) }, (_, i) => chosen.map((item) => ({ item, name: `${item.id}-${i + 1}` }))).flat();
await Promise.all([0, 1].map(async () => {
  for (let job = queue.shift(); job; job = queue.shift()) await check(job.item, job.name);
}));

writeFileSync(new URL("results.json", folder), JSON.stringify(results, null, 2));
for (const kind of new Set(results.map((result) => result.kind))) {
  const scores = results.filter((result) => result.kind === kind).map((result) => result.score);
  console.log(`${kind}: ${scores.filter((score) => score === "right").length} of ${scores.length} right (${[...new Set(scores)].map((score) => `${scores.filter((other) => other === score).length} ${score}`).join(", ")})`);
}
await closeFutureAgiTracing();
console.log(`Reviews: ${folder.pathname}`);
