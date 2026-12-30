import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Decisions } from "../src/memory.ts";
import type { Report } from "../src/report.ts";
import { runReview } from "../src/review.ts";
import { ReviewFolder } from "../src/steps.ts";
import { library } from "./library.ts";
import { team } from "./team.ts";

const { root, repo, git } = library();
after(() => rmSync(root, { recursive: true, force: true }));
const [baseSha, headSha] = [git("rev-parse", "HEAD~1"), git("rev-parse", "HEAD")];
const create = (name: string, decisions: string[] = []) => ReviewFolder.create(join(root, "runs"), { title: "shapes", project: "o/shapes", repo, baseSha, headSha, description: "Faster shapes", decisions }, name);
const reportOf = (folder: ReviewFolder) => folder.saved<{ value: Report }>("report")!.value;
const essence = ({ headline, surprises, minor, counts }: Report) => ({ headline, counts, surprises: surprises.map(({ title, evidence }) => [title, evidence.old, evidence.new, evidence.script]), minor });

/** Runs the review in its own process. With `killAt` it dies by SIGKILL once that many steps are saved. */
function work(folder: ReviewFolder, killAt?: number, answer?: object): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL("worker.ts", import.meta.url)), join(root, "runs"), folder.id, ...(answer ? [JSON.stringify(answer)] : [])], { stdio: ["ignore", "ignore", "pipe"] });
    let errors = "";
    child.stderr.on("data", (text) => (errors += text));
    const watch = setInterval(() => killAt !== undefined && folder.finished.length >= killAt && child.kill("SIGKILL"), 3);
    child.on("exit", (code, signal) => {
      clearInterval(watch);
      if (signal === null && code !== 0) reject(new Error(errors));
      else resolve(signal);
    });
  });
}

let expected: ReturnType<typeof essence>;
test("finds what the pull request doesn't mention, and waits for the maintainer", async () => {
  const folder = create("whole");
  assert.equal(await runReview(folder, { provider: team() }), "waiting");
  const report = reportOf(folder);
  expected = essence(report);
  assert.equal(report.mood, "bad");
  const shown = report.surprises.map(({ evidence }) => `${evidence.old} -> ${evidence.new}`);
  assert.ok(shown.some((line) => line.startsWith("0 -> raised TypeError")), shown.join("\n"));
  assert.ok(report.surprises.every(({ evidence }) => evidence.checked && /import shapes/.test(evidence.script)));
  assert.equal(existsSync(join(folder.path, "report.md")), true);
});

// 19 steps are saved in all. Killed at the start, in the first round, during a flight, while judging, and at the very end.
test("killed at any moment, the review finishes with the same report and repeats nothing", { concurrency: 3 }, async (all) => {
  await Promise.all([0, 1, 2, 5, 9, 10, 12, 13, 15, 17].map((killAt) => all.test(`with ${killAt} steps saved`, async () => {
    const folder = create(`kill-${killAt}`);
    assert.equal(await work(folder, killAt), "SIGKILL");
    const before = folder.finished;
    const log = join(folder.path, "calls.log");
    const calls = existsSync(log) ? readFileSync(log, "utf8") : "";
    writeFileSync(log, "");
    assert.equal(await work(folder), null);
    assert.deepEqual(essence(reportOf(folder)), expected);
    // What was on disk isn't asked again.
    const again = readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
    const ROLES: Record<string, string> = { "huginn-values": "odd values", "huginn-removed": "removed lines", "huginn-sizes": "sizes and limits", "huginn-state": "state and copies", "huginn-mixes": "combinations", "huginn-texts": "text in pieces", "muninn-reads": "reads", "huginn-scout": "scout", "huginn-closer": "closer", "muninn-judge": "judge" };
    for (const step of before) if (ROLES[step]) assert.ok(!again.includes(ROLES[step]), `${step} was asked again`);
    // The first two steps, making it run and reading the code, need no agent.
    assert.ok(calls.length > 0 || killAt < 3);
  })));
});

test("when no model has a request left, the review pauses, and nobody's empty hands are saved as a result", async () => {
  const folder = create("used-up");
  const all = team();
  let left = 4;
  const some = { ...all, generate: async (request: Parameters<typeof all.generate>[0]) => { if (left-- > 0) return all.generate(request); throw new Error("Every model's daily limit is used up (PerDay). Go on after midnight Pacific time."); } };
  await assert.rejects(runReview(folder, { provider: some }), /PerDay/);
  const trialsOf = (step: string) => folder.saved<{ value: { trials: unknown[] } }>(step)!.value.trials.length;
  const back = folder.finished.filter((step) => step.startsWith("huginn-") && step !== "huginn-scout");
  assert.ok(back.length < 6 && back.every((step) => trialsOf(step) > 0), back.join());
  assert.equal(folder.saved("flight"), undefined);
  // An earlier version did save them. They are asked again too, before anything runs.
  folder.save(back[0] ?? "huginn-values", { value: { trials: [] } });
  assert.equal(await runReview(folder, { provider: all }), "waiting");
  assert.deepEqual(essence(reportOf(folder)), expected);
  // The search for the likeliest breaks never stops a review, but it gets its second chance as well.
  assert.ok(trialsOf("huginn-scout") > 0);
});

test("only what the maintainer picked goes into the comment, and only a yes posts it", async () => {
  const posted: string[] = [];
  const post = async (body: string) => (posted.push(body), "https://github.com/o/shapes/pull/1#comment");
  const store = new Decisions(join(root, "decisions.json"), "o/shapes");
  const remember = (text: string) => store.add(text);
  const quiet = create("quiet");
  await runReview(quiet, { provider: team() });
  const [first, second] = reportOf(quiet).surprises;
  assert.equal(await runReview(quiet, { provider: team(), post, remember, answer: { comment: [first.id], intended: [{ id: second.id, reason: "It was a bug." }], post: false } }), "done");
  assert.deepEqual(posted, []);
  assert.match(readFileSync(join(quiet.path, "comment.md"), "utf8"), /What it doesn't mention/);
  const own = create("own");
  await runReview(own, { provider: team() });
  assert.ok(own.events.some(({ type, links }) => type === "report" && (links as unknown[]).length > 0));
  await runReview(own, { provider: team(), post, answer: { comment: [first.id], intended: [], post: false, text: "My words" } });
  assert.equal(readFileSync(join(own.path, "comment.md"), "utf8"), "My words");
  assert.match((await store.list())[0].text, /^Intended: .* Reason: It was a bug\.$/);
  const loud = create("loud");
  await runReview(loud, { provider: team() });
  await runReview(loud, { provider: team(), post, answer: { comment: [reportOf(loud).surprises[0].id], intended: [], post: true } });
  assert.equal(posted.length, 1);
  assert.equal((posted as string[])[0].split(/^### /m).length, 2);
  // Asked again after a stop, it doesn't post twice.
  await runReview(loud, { provider: team(), post, answer: { comment: [reportOf(loud).surprises[0].id], intended: [], post: true } });
  assert.equal(posted.length, 1);
});
test("decisions stay on disk, belong to one project and can be forgotten", async () => {
  const file = join(root, "two.json");
  await new Decisions(file, "a/a").add("Error text isn't API");
  const again = new Decisions(file, "a/a");
  assert.equal((await again.list()).length, 1);
  assert.deepEqual(await new Decisions(file, "b/b").list(), []);
  await again.forget((await again.list())[0].id);
  assert.deepEqual(await new Decisions(file, "a/a").list(), []);
});
test("a change without Python code is refused in plain words", async () => {
  const folder = ReviewFolder.create(join(root, "runs"), { title: "t", project: "p", repo, baseSha: headSha, headSha, description: "", decisions: [] }, "empty");
  await assert.rejects(runReview(folder, { provider: team() }), /no Python code/);
});
test("when the versions can't even be read, the page hears why and the review isn't left locked", async () => {
  const folder = create("unreadable");
  const broken = ReviewFolder.create(join(folder.path, ".."), { ...folder.start, baseSha: "0".repeat(40) }, "unreadable-2");
  await assert.rejects(runReview(broken, { provider: team() }));
  assert.match(readFileSync(join(broken.path, "events.jsonl"), "utf8"), /"type":"failed"/);
  assert.equal(broken.worker, undefined);
});
test("two processes can't work on one review, but a dead one's lock is ignored", () => {
  const folder = create("locks");
  writeFileSync(join(folder.path, "worker"), String(process.ppid));
  assert.throws(() => folder.lock(), /still running/);
  writeFileSync(join(folder.path, "worker"), "2147483646");
  folder.lock()();
});
