import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Comparison, prove } from "./comparison.ts";
import { loadEnv } from "./env.ts";
import { fetchPullRequest, parsePullRequest } from "./github.ts";
import { render } from "./render.ts";
import { AGENT_VERSION, DEFAULT_MODEL, review } from "./review.ts";
import { RunFolder } from "./runlog.ts";
import { describe } from "./verdict.ts";

const RUNS = process.env.TWO_RAVENS_RUNS ?? fileURLToPath(new URL("../runs/", import.meta.url));
const CACHE = fileURLToPath(new URL("../corpus/pulls/", import.meta.url));
const USAGE = `Usage:
  npm run review -- <link to a GitHub pull request>
  npm run review -- <repo> <base> <head> [description.md]
  npm run resume                      the newest unfinished review
  npm run resume -- <run id>
  npm run prove -- <repo> <base> <head> <probe.py>`;

/** Runs or continues a review. Progress goes to stderr, the report to stdout. */
async function work(run: RunFolder): Promise<void> {
  if (run.report) return console.log(run.report);
  const { start } = run;
  if (start.agent !== AGENT_VERSION) throw new Error("Two Ravens' instructions have changed since this review started. Start it again.");
  const unlock = run.lock();
  try {
    const log = run.openLog();
    const { replies, probes } = log.saved;
    console.error(`Review ${run.id}: ${start.title}`);
    if (replies > 0) console.error(`Resuming with ${replies} saved model replies and ${probes} saved probes.`);
    const comparison = new Comparison(start.repo, start.baseSha, start.headSha);
    try {
      await comparison.prepare((line) => console.error(line));
      const result = await review(comparison, start.description, { model: start.model, log, onProgress: (line) => console.error(line) });
      const report = render(result);
      run.finish(result, report);
      console.log(report);
    } finally {
      comparison.close();
    }
  } catch (error) {
    console.error(`\nStopped. What's done is saved. Continue with: npm run resume -- ${run.id}`);
    throw error;
  } finally {
    unlock();
  }
}

async function main([command, first, base, head, file]: string[]): Promise<void> {
  if (command === "prove" && file) {
    const receipt = await prove(first, base, head, readFileSync(file, "utf8"));
    console.log(`Verdict: ${receipt.verdict}`);
    console.log(`Old ${receipt.baseSha.slice(0, 7)}: ${describe(receipt.base[0])}`);
    console.log(`New ${receipt.headSha.slice(0, 7)}: ${describe(receipt.head[0])}`);
    return;
  }
  if (command === "resume") {
    loadEnv();
    return work(RunFolder.open(RUNS, first));
  }
  const pull = command === "review" && first ? parsePullRequest(first) : undefined;
  if (command !== "review" || !first || (!pull && !head)) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  loadEnv();
  const model = process.env.TWO_RAVENS_MODEL ?? DEFAULT_MODEL;
  if (pull) {
    console.error("Downloading both versions...");
    return work(RunFolder.create(RUNS, { ...(await fetchPullRequest(pull, CACHE)), model, agent: AGENT_VERSION }));
  }
  const repo = resolve(first);
  const comparison = new Comparison(repo, base, head); // turns branch names into exact versions
  comparison.close();
  const { baseSha, headSha, message } = comparison;
  const description = file ? readFileSync(file, "utf8") : message;
  return work(RunFolder.create(RUNS, { title: `${repo} ${baseSha.slice(0, 7)}..${headSha.slice(0, 7)}`, repo, baseSha, headSha, description, model, agent: AGENT_VERSION }));
}

await main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
