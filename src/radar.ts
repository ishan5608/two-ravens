/**
 * Reviews the newest merged pull requests of many libraries, one after the other, and keeps a table of what it found.
 * npm run radar -- --list            only shows which pull requests it would review
 * npm run radar -- --most 40         reviews up to 40 of them; stop it any time and start it again to go on
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { closeFutureAgiTracing } from "@future-agi/omega-core";
import { loadEnv } from "./env.ts";
import { explain } from "./errors.ts";
import { api, fetchPullRequest } from "./github.ts";
import { createLadder } from "./model.ts";
import type { Report } from "./report.ts";
import { runReview } from "./review.ts";
import { ReviewFolder } from "./steps.ts";
import { futureAgiChecker } from "./wording.ts";

const { values } = parseArgs({ options: { list: { type: "boolean", default: false }, most: { type: "string", default: "10" }, each: { type: "string", default: "3" }, days: { type: "string", default: "120" }, file: { type: "string" } } });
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

loadEnv();
const root = here("../radar/");
mkdirSync(root, { recursive: true });
const listFile = join(root, "candidates.json");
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
const nameOf = ({ project, number }: Candidate) => `${project.replace("/", "__")}__${number}`;
const finished = (item: Candidate) => existsSync(join(root, nameOf(item), "steps", "report.json")) || existsSync(join(root, nameOf(item), "refused"));
let left = Number(values.most);
for (const item of list) {
  if (left <= 0) break;
  if (finished(item)) continue;
  left--;
  const name = nameOf(item);
  const start = Date.now();
  try {
    const folder = ReviewFolder.ids(root).includes(name) ? ReviewFolder.open(root, name) : ReviewFolder.create(root, { ...(await fetchPullRequest({ owner: item.project.split("/")[0], repo: item.project.split("/")[1], number: item.number }, here("../corpus/pulls/"))), pull: `https://github.com/${item.project}/pull/${item.number}`, decisions: [] }, name);
    await runReview(folder, { provider, checkWording: futureAgiChecker() });
    const { headline, surprises, counts } = folder.saved<{ value: Report }>("report")!.value;
    console.log(`${item.project}#${item.number} ${item.title.slice(0, 60)}\n   ${headline} (${counts.inputs} inputs, ${Math.round((Date.now() - start) / 1000)} s)${surprises.map(({ title, matters }) => `\n   - ${matters}: ${title}`).join("")}`);
  } catch (error) {
    const text = explain(error);
    console.log(`${item.project}#${item.number}: ${text.slice(0, 200)}`);
    if (/daily request limit|PerDay/.test(text)) break;
    if (ReviewFolder.ids(root).includes(name) && /no Python code|too large|can't be installed|can't install/.test(text)) writeFileSync(join(root, name, "refused"), text);
  }
}
await closeFutureAgiTracing();
