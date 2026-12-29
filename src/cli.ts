import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { closeFutureAgiTracing } from "@future-agi/omega-core";
import { Comparison } from "./comparison.ts";
import { loadEnv } from "./env.ts";
import { explain } from "./errors.ts";
import { fetchPullRequest, parsePullRequest, postComment } from "./github.ts";
import { Decisions } from "./memory.ts";
import { createLadder } from "./model.ts";
import type { Report } from "./report.ts";
import { runReview, type MaintainerAnswer } from "./review.ts";
import { ReviewFolder, type ReviewEvent } from "./steps.ts";
import { futureAgiChecker } from "./wording.ts";

export const RUNS = process.env.TWO_RAVENS_RUNS ?? fileURLToPath(new URL("../runs/", import.meta.url));
const CACHE = fileURLToPath(new URL("../corpus/pulls/", import.meta.url));
const USAGE = `Usage:
  npm start                                        the screen, at http://localhost:4177
  npm run review -- <link to a GitHub pull request>
  npm run review -- <repo> <base> <head> [description.md]
  npm run resume [-- <review>]                     goes on with a review that was stopped
  npm run decide [-- <review>]                     comment, intended or skip, for each surprise
  npm run memory -- <project> [forget <number>]    what it remembers about a project`;

const decisionsOf = (project: string) => new Decisions(`${RUNS}/decisions.json`, project);

/** What happens, as lines for a terminal. */
function print(event: ReviewEvent): void {
  const say = (line: string) => console.error(line);
  const list = (value: unknown) => value as Record<string, any>[];
  switch (event.type) {
    case "worker": return say(event.resumed ? `Going on with ${(event.kept as string[]).length} saved steps (process ${event.pid})` : `Started (process ${event.pid})`);
    case "say": return say(`  ${event.text}`);
    case "bird": return say(`  Huginn, ${event.angle}: ${(event.trials as string[]).length} trials`);
    case "promises": return say(`  Muninn found ${list(event.claims).length} promises`);
    case "flight": return list(event.reports).length > 0 ? say(`  Flight ${event.round}: ${list(event.reports).reduce((sum, { inputs }) => sum + inputs, 0)} inputs on both versions, ${list(event.reports).reduce((sum, { differences }) => sum + differences.length, 0)} kinds of difference`) : undefined;
    case "confirmed": return say(`  ${event.confirmed} of ${event.of} picked differences came back every time`);
  }
}

/** Runs or continues a review in this process. */
export async function work(folder: ReviewFolder, answer?: MaintainerAnswer): Promise<void> {
  const { start } = folder;
  const pull = start.pull ? parsePullRequest(start.pull) : undefined;
  const provider = createLadder(undefined, (text) => folder.emit("say", { text }));
  const store = decisionsOf(start.project);
  await runReview(folder, {
    provider, checkWording: futureAgiChecker(), ...(answer ? { answer } : {}), remember: (decision) => store.add(decision),
    ...(pull ? { post: (body: string) => postComment(pull, body, folder.id) } : {}),
  });
}

/** Makes the folder of a new review from a pull request's link. */
export async function startFromLink(link: string): Promise<ReviewFolder> {
  const pull = parsePullRequest(link);
  if (!pull) throw new Error("That isn't a link to a GitHub pull request.");
  const { title, project, repo, baseSha, headSha, description, author } = await fetchPullRequest(pull, CACHE);
  return ReviewFolder.create(RUNS, { title, project, pull: link, repo, baseSha, headSha, description, author, decisions: (await decisionsOf(project).list()).map(({ text }) => text) });
}

async function startFromRepository(path: string, base: string, head: string, file?: string): Promise<ReviewFolder> {
  const repo = resolve(path);
  const comparison = new Comparison(repo, base, head); // turns branch names into exact versions
  comparison.close();
  const { baseSha, headSha, message } = comparison;
  return ReviewFolder.create(RUNS, { title: `${repo.split("/").at(-1)} ${baseSha.slice(0, 7)}..${headSha.slice(0, 7)}`, project: repo, repo, baseSha, headSha, description: file ? readFileSync(file, "utf8") : message, decisions: (await decisionsOf(repo).list()).map(({ text }) => text) });
}

async function review(folder: ReviewFolder): Promise<void> {
  console.error(`Review ${folder.id}: ${folder.start.title}`);
  folder.onEvent(print);
  try {
    await work(folder);
    console.log(readFileSync(`${folder.path}/report.md`, "utf8"));
    console.error(`Decide what to post: npm run decide -- ${folder.id}`);
  } catch (error) {
    console.error(`\nStopped. What's done is saved. Go on with: npm run resume -- ${folder.id}`);
    throw error;
  }
}

/** Asks about each surprise. Nothing is posted that the maintainer didn't approve. */
async function decide(folder: ReviewFolder): Promise<void> {
  const report = folder.saved<{ value: Report }>("report")?.value;
  if (!report) throw new Error("That review isn't finished. Resume it first.");
  if (folder.saved("comment")) throw new Error("You already decided about this review.");
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  const answer: MaintainerAnswer = { comment: [], intended: [], post: false };
  try {
    for (const surprise of report.surprises) {
      console.log(`\n${surprise.title}\n  before: ${surprise.evidence.old}\n  after:  ${surprise.evidence.new}`);
      let choice = "";
      while (!["c", "i", "s"].includes(choice)) choice = (await lines.question("  [c]omment on it, [i]ntended, or [s]kip? ")).trim().toLowerCase();
      if (choice === "c") answer.comment.push(surprise.id);
      if (choice === "i") answer.intended.push({ id: surprise.id, reason: (await lines.question("  Why is it intended? This is remembered: ")).trim() });
    }
    if (answer.comment.length > 0 && folder.start.pull) answer.post = (await lines.question(`Post a comment about ${answer.comment.length} of them on ${folder.start.title}? Type yes: `)).trim().toLowerCase() === "yes";
  } finally {
    lines.close();
  }
  folder.onEvent((event) => { if (event.type === "decided") console.log(event.link ? `Posted: ${event.link}` : event.body ? `The comment is in ${folder.path}/comment.md` : "Nothing to comment on."); });
  await work(folder, answer);
}

async function main([command, first, second, third, fourth]: string[]): Promise<void> {
  const newest = () => ReviewFolder.ids(RUNS).at(-1) ?? "";
  if (command === "memory" && first) {
    const store = decisionsOf(first);
    const all = await store.list();
    if (second === "forget") {
      const chosen = all[Number(third) - 1];
      if (!chosen) throw new Error(`There is no decision ${third}`);
      await store.forget(chosen.id);
      return console.log(`Forgotten: ${chosen.text}`);
    }
    return console.log(all.length === 0 ? "No decisions yet." : all.map(({ text }, i) => `${i + 1}. ${text}`).join("\n"));
  }
  if (!["review", "resume", "decide", "worker"].includes(command) || (command === "review" && !first)) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  loadEnv();
  if (command === "review") return review(third ? await startFromRepository(first, second, third, fourth) : await startFromLink(first));
  if (command === "resume") return review(first ? ReviewFolder.open(RUNS, first) : ReviewFolder.unfinished(RUNS));
  if (command === "decide") return decide(ReviewFolder.open(RUNS, first || newest()));
  // Started by the screen: everything it has to say goes through the review's events.
  return work(ReviewFolder.open(RUNS, first), second ? (JSON.parse(second) as MaintainerAnswer) : undefined);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(explain(error));
    process.exitCode = 1;
  });
  await closeFutureAgiTracing(); // sends the rest of the trace
}
