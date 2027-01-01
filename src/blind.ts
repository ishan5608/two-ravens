/** Blind test: the agent gets a real pull request and nothing else. What to expect stays in cases/blind.json. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { closeFutureAgiTracing } from "@future-agi/omega-core";
import { Comparison } from "./comparison.ts";
import type { Context } from "./context.ts";
import { envOrQuit } from "./env.ts";
import { explain } from "./errors.ts";
import { createLadder } from "./model.ts";
import type { Report } from "./report.ts";
import { runReview, type Evidenced } from "./review.ts";
import { isRepaired, scoreOf, type BlindCase } from "./score.ts";
import { ReviewFolder } from "./steps.ts";
import { Swarm, type Trial } from "./swarm.ts";
import { futureAgiChecker } from "./wording.ts";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { split: { type: "string", default: "dev" }, kind: { type: "string" }, fetch: { type: "boolean", default: false }, continue: { type: "string" }, at: { type: "string", default: "2" } } });
const corpus = process.env.TWO_RAVENS_CORPUS ?? fileURLToPath(new URL("../corpus/repos/", import.meta.url));
const all = JSON.parse(readFileSync(new URL("../cases/blind.json", import.meta.url), "utf8")) as BlindCase[];

// Naming a held-out case is not enough: looking at them while improving the agent would spoil the score.
const chosen = all.filter((item) => item.split === values.split && (!values.kind || item.kind === values.kind) && (positionals.length === 0 || positionals.includes(item.id)));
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

envOrQuit();
// --continue <folder name> finishes a run that errors or a stop cut short. Saved steps are not paid for again.
const root = fileURLToPath(new URL(`../reviews/${values.continue ?? `${values.split}-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}`}/`, import.meta.url));
mkdirSync(root, { recursive: true });
const provider = createLadder();
const results: { id: string; kind: BlindCase["kind"]; score: string; headline?: string }[] = [];

/** Which findings, and whether a kept promise, are what the project's own later fix is about. */
async function knownBreaks(item: BlindCase, folder: ReviewFolder): Promise<{ known: number[]; promised: boolean }> {
  if (!item.repairedBy) return { known: [], promised: false };
  const flights = ["flight", "second-flight"].map((step) => folder.saved<{ value: { trials: Trial[] } }>(step)!.value.trials);
  const { findings, kept } = folder.saved<{ value: Evidenced }>("evidence")!.value;
  const differences = [...findings, ...kept].map(({ difference }) => difference);
  const context = folder.saved<{ value: Context }>("context")!.value;
  const repaired = new Comparison(repoOf(item), `${item.repairedBy}^1`, item.repairedBy);
  try {
    await repaired.prepare();
    const again = await new Swarm({ dirs: repaired.dirs, image: repaired.image, python: repaired.python, roots: repaired.roots, places: [], words: context.words, numbers: context.numbers }).again(flights.flat(), differences);
    // The made inputs depend on the words of the change. Another input under the same number says nothing about this one.
    const hits = differences.map(({ example }, i) => again[i]?.x === example.x && isRepaired(example, again[i]));
    return { known: findings.filter((_, i) => hits[i]).map(({ id }) => id), promised: hits.slice(findings.length).some(Boolean) };
  } finally {
    repaired.close();
  }
}

async function check(item: BlindCase): Promise<void> {
  const start = Date.now();
  let score = "ERROR";
  let detail: string;
  let headline: string | undefined;
  try {
    let folder: ReviewFolder;
    if (ReviewFolder.ids(root).includes(item.id)) folder = ReviewFolder.open(root, item.id);
    else {
      const comparison = new Comparison(repoOf(item), `${item.commit}^1`, item.commit);
      comparison.close();
      folder = ReviewFolder.create(root, { title: item.id, project: item.project, repo: repoOf(item), baseSha: comparison.baseSha, headSha: comparison.headSha, description: comparison.message, decisions: [] }, item.id);
    }
    await runReview(folder, { provider, checkWording: futureAgiChecker() });
    const report = folder.saved<{ value: Report }>("report")!.value;
    const { known, promised } = await knownBreaks(item, folder);
    score = scoreOf(item.kind, report, known, promised);
    headline = report.headline;
    detail = `${report.surprises.length} surprises, ${report.minor.length} minor, ${report.promises.filter(({ verdict }) => verdict === "kept").length}/${report.promises.length} promises shown, ${report.counts.inputs} inputs${item.repairedBy ? `, known break is ${known.join(" ") || "not among them"}` : ""}`;
    writeFileSync(join(folder.path, "score.json"), JSON.stringify({ score, known }));
  } catch (error) {
    detail = explain(error).slice(0, 200);
  }
  results.push({ id: item.id, kind: item.kind, score, ...(headline ? { headline } : {}) });
  console.log(`${score.padEnd(9)} ${item.id} (${item.kind}): ${detail}, ${Math.round((Date.now() - start) / 1000)} s`);
}

// A few reviews at a time: more would only wait for the free tier's limits.
const queue = [...chosen];
await Promise.all(Array.from({ length: Number(values.at) }, async () => {
  for (let item = queue.shift(); item; item = queue.shift()) await check(item);
}));

writeFileSync(join(root, "results.json"), JSON.stringify(results, null, 2));
for (const kind of new Set(results.map((result) => result.kind))) {
  const scores = results.filter((result) => result.kind === kind).map((result) => result.score);
  console.log(`${kind}: ${scores.filter((score) => score === "right").length} of ${scores.length} right (${[...new Set(scores)].map((score) => `${scores.filter((other) => other === score).length} ${score}`).join(", ")})`);
}
console.log(`Models: ${JSON.stringify(provider.answered)}`);
await closeFutureAgiTracing();
console.log(`Reviews: ${root}`);
