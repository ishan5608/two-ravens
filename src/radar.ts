/**
 * Reviews the newest merged pull requests of many libraries, one after the other, and keeps a table of what it found.
 * npm run radar -- --list            only shows which pull requests it would review
 * npm run radar -- --check           only makes them run, without asking a model, and says which ones can't be reviewed
 * npm run radar -- --most 40         reviews up to 40 of them; stop it any time and start it again to go on
 * --pulls <file.json> takes another list, --at 3 works on three at a time
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { closeFutureAgiTracing } from "@future-agi/omega-core";
import { envOrQuit } from "./env.ts";
import { explain } from "./errors.ts";
import { api, fetchPullRequest } from "./github.ts";
import { Comparison } from "./comparison.ts";
import { createLadder } from "./model.ts";
import type { Report } from "./report.ts";
import { runReview } from "./review.ts";
import { ReviewFolder } from "./steps.ts";
import { futureAgiChecker } from "./wording.ts";

const { values } = parseArgs({ options: { list: { type: "boolean", default: false }, most: { type: "string", default: "10" }, each: { type: "string", default: "3" }, days: { type: "string", default: "120" }, file: { type: "string" }, pulls: { type: "string" }, check: { type: "boolean", default: false }, at: { type: "string", default: "1" } } });
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const projects = readFileSync(values.file ?? here("../cases/libraries.txt"), "utf8").split("\n").map((line) => line.replace(/#.*/, "").trim()).filter(Boolean);
const NOT_CODE = /(^|\/)(tests?|testing|docs?|examples?|benchmarks?|scripts?|tools?|\.github)\/|(^|\/)(test_[^/]*|[^/]*_test|conftest|setup|noxfile|tasks|_version|__version__|version)\.py$/;

interface Candidate { project: string; number: number; title: string; author: string; merged: string; lines: number }

/** Small changes to the library's own code. Bots that bump versions, and huge changes, tell little. */
async function candidates(project: string): Promise<Candidate[]> {
  const since = Date.now() - Number(values.days) * 86_400_000;
  const pulls = (await api(`repos/${project}/pulls?state=closed&sort=updated&direction=desc&per_page=60`)) as { number: number; title: string; merged_at: string | null; user: { login: string; type: string } }[];
  const found: Candidate[] = [];
  for (const pull of pulls.filter(({ merged_at }) => merged_at && Date.parse(merged_at) > since).sort((a, b) => b.merged_at!.localeCompare(a.merged_at!))) {
    if (found.length >= Number(values.each)) break;
    if (/^(bump|chore\(deps|update .* requirement|\[pre-commit|release|prepare)/i.test(pull.title) || /\[bot\]|dependabot|renovate|pre-commit/.test(pull.user.login)) continue;
    const files = (await api(`repos/${project}/pulls/${pull.number}/files?per_page=100`)) as { filename: string; status: string; changes: number; patch?: string }[];
    const code = files.filter(({ filename }) => filename.endsWith(".py") && !NOT_CODE.test(filename));
    const lines = code.reduce((sum, { changes }) => sum + changes, 0);
    if (code.length === 0 || code.length > 4 || lines < 2 || lines > 300 || code.every(({ status }) => status === "added")) continue;
    found.push({ project, number: pull.number, title: pull.title, author: pull.user.login, merged: pull.merged_at!.slice(0, 10), lines });
  }
  return found;
}

envOrQuit();
const root = here("../radar/");
mkdirSync(root, { recursive: true });
const listFile = values.pulls ?? join(root, "candidates.json");
let list: Candidate[] = existsSync(listFile) ? (JSON.parse(readFileSync(listFile, "utf8")) as Candidate[]) : [];
if (list.length === 0 || values.list) {
  const lists: Candidate[][] = [];
  for (let i = 0; i < projects.length; i += 6) lists.push(...(await Promise.all(projects.slice(i, i + 6).map((project) => candidates(project).catch((error: Error) => { console.error(`${project}: ${error.message}`); return []; })))));
  // One pull request of every library first, then a second of each.
  list = Array.from({ length: Number(values.each) }, (_, turn) => lists.flatMap((one) => one.slice(turn, turn + 1))).flat();
  writeFileSync(listFile, JSON.stringify(list, null, 1));
}
if (values.list) {
  for (const { project, number, title, author, merged, lines } of list) console.log(`${merged} ${project}#${number} (${lines} lines, ${author}): ${title.slice(0, 80)}`);
  console.log(`${list.length} pull requests in ${new Set(list.map(({ project }) => project)).size} libraries`);
  process.exit();
}

const provider = createLadder();
const start = async (item: Candidate, name: string) => ReviewFolder.ids(root).includes(name) ? ReviewFolder.open(root, name) : ReviewFolder.create(root, { ...(await fetchPullRequest({ owner: item.project.split("/")[0], repo: item.project.split("/")[1], number: item.number }, here("../corpus/pulls/"))), pull: `https://github.com/${item.project}/pull/${item.number}`, decisions: [] }, name);
const nameOf = ({ project, number }: Candidate) => `${project.replace("/", "__")}__${number}`;
const finished = (item: Candidate) => existsSync(join(root, nameOf(item), "steps", "report.json")) || existsSync(join(root, nameOf(item), "refused"));

/** Everything a review does before it asks a model. What's found out is kept for the review. */
async function check(item: Candidate): Promise<string> {
  const name = nameOf(item);
  const folder = await start(item, name);
  const comparison = new Comparison(folder.start.repo, folder.start.baseSha, folder.start.headSha, join(folder.path, "code"));
  try {
    if (comparison.places.length === 0) return "no code outside tests";
    const environment = await folder.once("environment", () => comparison.prepare());
    const loaded = [...new Set(Object.values(environment.modules))].filter((one) => !environment.broken[one]);
    const problems = Object.entries(environment.broken).map(([one, why]) => `${one}: ${why}`).join(" | ");
    return `${loaded.length === 0 ? "CAN'T LOAD" : problems ? "PARTLY" : "loads"} ${problems}${environment.note ? ` (${environment.note})` : ""}`;
  } finally {
    comparison.close();
  }
}

async function review(item: Candidate): Promise<string> {
  const name = nameOf(item);
  const from = Date.now();
  try {
    const folder = await start(item, name);
    await runReview(folder, { provider, checkWording: futureAgiChecker() });
    const { headline, surprises, counts } = folder.saved<{ value: Report }>("report")!.value;
    return `${headline} (${counts.inputs} inputs, ${Math.round((Date.now() - from) / 1000)} s)${surprises.map(({ title, matters }) => `\n   - ${matters}: ${title}`).join("")}`;
  } catch (error) {
    if (ReviewFolder.ids(root).includes(name) && /no Python code|too large|can't be loaded/.test(explain(error))) writeFileSync(join(root, name, "refused"), explain(error));
    throw error;
  }
}

const queue = list.filter((item) => (values.check ? !existsSync(join(root, nameOf(item), "steps", "environment.json")) : !finished(item))).slice(0, Number(values.most));
await Promise.all(Array.from({ length: Number(values.at) }, async () => {
  for (let item = queue.shift(); item; item = queue.shift()) {
    const from = Date.now();
    const line = await (values.check ? check(item) : review(item)).catch((error: unknown) => {
      if (/daily request limit|PerDay/.test(explain(error))) queue.length = 0;
      return `ERROR ${explain(error).slice(0, 300)}`;
    });
    console.log(`${item.project}#${item.number} ${item.title.slice(0, 60)}\n   ${line}${values.check ? ` ${Math.round((Date.now() - from) / 1000)} s` : ""}`);
  }
}));
await closeFutureAgiTracing();
