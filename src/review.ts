import { paidScout, scout, votesOnce, withJudge } from "./scout.ts";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  AgentWorkflowRunner, InMemoryTraceSink, OmegaRuntime, ProviderRegistry, ToolRegistry, defineWorkflow, inputStep, outputStep, tool, toolStep, traceEventSpanId, waitStep, workflowEdge,
  type AgentWorkflowCheckpoint, type ModelProvider, type ToolExecutionContext,
} from "@future-agi/omega-core";
import { ANGLES } from "./angles.ts";
import { explain, isUsedUp } from "./errors.ts";
import { Comparison } from "./comparison.ts";
import { describeContext, readContext, type Context } from "./context.ts";
import { docker, type Environment } from "./environment.ts";
import { describeBroken as describeMisfits, ofTheChange, LETTERS, describeOutcome, describeRound, describeUnreached, insideJob, readTrials, reduce, usesInnerParts, usesPrivateModules, type TrialReport } from "./flock.ts";
import { sendTop } from "./trace.ts";
import { lifeTrials } from "./life.ts";
import { countVotes, describeClaims, describeRemoved, announcedBy, announcedSchema, claimsOf, describeInputs, fitSchema, judgeSchema, linesOf, namesOnly, ownWords, readClaimTrials, speaking, readingSchema, type Judged, type Promises, type Reading } from "./muninn.ts";
import { Ravens, type TraceParent } from "./ravens.ts";
import { headlineOf, markdown, type Evidence, type PromiseResult, type Report, type Surprise, type Wording } from "./report.ts";
import { linksOf } from "./links.ts";
import { writeWhole, type ReviewFolder } from "./steps.ts";
import { EFFECTS, Swarm, effectOf, kindsOf, pick, type Difference, type Flight as Flight_, type Outcome, type Trial } from "./swarm.ts";
import type { WordingChecker } from "./wording.ts";

interface Flight { trials: Trial[]; reports: TrialReport[] }

/** What the maintainer decided, by the numbers of the surprises. */
export interface MaintainerAnswer { comment: number[]; intended: { id: number; reason: string }[]; post: boolean; /** The comment as the maintainer edited it. */ text?: string }

export interface ReviewOptions {
  provider: ModelProvider & { readonly answered?: Record<string, number> };
  checkWording?: WordingChecker;
  /** Continues a review that waits for the maintainer. */
  answer?: MaintainerAnswer;
  /** Posts an approved comment and returns its link. */
  post?: (body: string) => Promise<string>;
  remember?: (decision: string) => Promise<void>;
  signal?: AbortSignal;
}

const cut = (text: string, length: number) => (text.length <= length ? text : `${text.slice(0, length)}…`);
const MATTERS = ["high", "medium", "low"] as const;

/** A sentence that code can write itself, so it's always true. */
export function plainTitle({ effect, example, seeded }: Pick<Difference, "effect" | "example" | "seeded">): string {
  // Only code that makes the input again may stand for it. How an object prints can hide what it is.
  const input = `${example.plain && !example.looks ? "" : "an input that prints as "}${cut((example.looks ?? example.x).replace(/\s+/g, " "), 60)}`;
  const now = example.new.kind === "raised" ? `raises ${example.new.type}` : example.new.kind === "timeout" ? "never finishes" : example.new.kind === "crashed" ? "crashes the process" : "gives a different result";
  const title = effect === "works now" ? `For ${input} the old version raised ${example.old.type}, the new version returns a result` : effect === "loses" ? `For ${input} part of the result is missing in the new version` : `For ${input} the new version ${now}`;
  return seeded ? `${title}, in some runs only` : title;
}

/** How long the review waits for the strongest free model. Less is quicker in front of people, and misses a few breaks. */
const SCOUT_SECONDS = Number(process.env.TWO_RAVENS_SCOUT_SECONDS ?? 240);
/** In front of a script whose result depends on it. Without this line somebody runs it, sees nothing and stops believing us. */
export const SEEDED = "# Only shows in some runs, because it depends on Python's hash seed. Run it with PYTHONHASHSEED=1\n";

const seen = (outcome: Outcome) => (outcome.kind === "returned" ? (outcome.printed ?? "").trimEnd() || "(prints nothing)" : describeOutcome({ ...outcome, printed: undefined }));

/**
 * An agent that doesn't answer costs the review one view, no more. But when no model has a request left today, the review
 * stops, and this step is asked again when it's carried on. Saved as "nothing found", it would never be.
 */
const goOnWith = <T>(nothing: T) => (error: unknown): T => {
  if (isUsedUp(error)) throw error;
  return nothing;
};

/** Searches that were saved without a single trial get another chance, as long as nothing has run yet. */
function forgetEmptyHands(folder: ReviewFolder): void {
  if (folder.saved("flight")) return;
  const empty = [...ANGLES.map(({ id }) => `huginn-${id}`), "huginn-scout"].filter((step) => folder.saved<{ value: { trials: unknown[] } }>(step)?.value.trials.length === 0);
  const promises = folder.saved<{ value: Promises }>("muninn-promises")?.value;
  if (promises?.trials.length === 0 && promises.claims.some(({ kind }) => kind === "changes")) empty.push("muninn-promises");
  if (empty.length === 0) return;
  for (const step of empty) folder.forget(step);
  // The workflow's own checkpoint counts them as done. Without it, it starts at the top and reads back everything else.
  rmSync(join(folder.path, "checkpoint.json"), { force: true });
}

/** Runs or continues a review until it waits for the maintainer, or until it's done. */
export async function runReview(folder: ReviewFolder, options: ReviewOptions): Promise<"waiting" | "done"> {
  const { start } = folder;
  const { provider, checkWording } = options;
  const unlock = folder.lock();
  forgetEmptyHands(folder);
  const kept = folder.finished;
  folder.emit("worker", { pid: process.pid, resumed: kept.length > 0, kept });
  let comparison: Comparison;
  try {
    comparison = new Comparison(start.repo, start.baseSha, start.headSha, join(folder.path, "code"));
  } catch (error) {
    // The page has to hear about this too. Otherwise it only sees a process that is gone, and says that somebody killed it.
    folder.emit("failed", { text: explain(error) });
    unlock();
    throw error;
  }
  const ravens = new Ravens(withJudge(provider));
  const label = `two-ravens.review=${folder.id}`;
  try {
    if (kept.length > 0) {
      const left = (await docker(["ps", "-q", "--filter", `label=${label}`], 15_000)).split("\n").filter(Boolean);
      if (left.length > 0) await docker(["rm", "-f", ...left], 30_000).catch(() => {});
    }
    if (comparison.places.length === 0) throw new Error("This change has no Python code outside tests and documentation.");
    if (comparison.diff.length > 90_000) throw new Error(`This change is too large to review (${comparison.diff.length.toLocaleString("en")} characters, at most 90,000).`);
    folder.emit("say", { text: "Preparing both versions" });
    const say = (text: string) => folder.emit("say", { text });
    const environment = await folder.once<Environment>("environment", () => comparison.prepare(say));
    await comparison.restore(environment, say);
    // Better to say so now than to let the agents write trials that can't run.
    const loaded = [...new Set(Object.values(environment.modules))];
    if (loaded.length === 0 || loaded.every((name) => /^(ImportError|ModuleNotFoundError|SyntaxError|Crash|TimeoutError)/.test(environment.broken[name] ?? ""))) throw new Error(`The changed code can't be loaded here, so it can't be tested. ${loaded.length === 0 ? "It isn't in a place that Python can import from." : `${loaded[0]}: ${environment.broken[loaded[0]]}`}${environment.note ? ` ${environment.note}` : ""}`);
    const context = await folder.once<Context>("context", () => readContext(comparison));
    folder.emit("context", { changed: context.changed.map(({ module, name, public: open }) => ({ name: `${module}.${name}`, public: open })), places: comparison.places, diff: cut(comparison.diff, 40_000), tests: context.tests.length });
    const swarm = new Swarm({ label, dirs: comparison.dirs, image: comparison.image, python: comparison.python, roots: comparison.roots, places: comparison.places, words: context.words, numbers: context.numbers });
    const words = ownWords(start.description);
    const lines = [...linesOf(words, 45), ...linesOf(comparison.docs, 15)];
    const pullText = `<pull_request_text>\n${words}\n</pull_request_text>`;
    const diffText = `<diff>\n${comparison.diff}\n</diff>`;
    const material = `${pullText}\n\n${diffText}\n\n${describeContext(context)}${describeBroken(environment)}`;

    const have = <T>(step: string): T => {
      const saved = folder.saved<{ value: T }>(step);
      if (!saved) throw new Error(`Step "${step}" is missing`);
      return saved.value;
    };
    // One review is one trace in Future AGI, also when it was killed and resumed: the id comes from the review's folder.
    const hex = (text: string, length: number) => createHash("sha256").update(text).digest("hex").slice(0, length);
    const place = folder.path.split(/[\\/]/).slice(-2).join("/");
    const trace: TraceParent = { traceId: hex(place, 32), spanId: hex(`${place} root`, 16), sampled: true };
    const stepSpans = new Map<string, string>();
    /** Hangs an agent's run under the workflow step that asked it. */
    const under = (run: ToolExecutionContext): TraceParent => ({ ...trace, spanId: stepSpans.get(String(run.toolCallId)) ?? trace.spanId });
    const askTrials = (agent: string, question: string, trace?: TraceParent) => ravens.tell(agent, question, (reply) => { const trials = readTrials(reply).slice(0, 6); return trials.length > 0 ? trials : undefined; }, "I found no complete trial in that. Reply with headings and Python code blocks, each with INPUTS and def run(x), as your instructions say.", trace);
    /** Trials the agents wrote, run on both versions while the screen watches. */
    const fly = async (written: { name: string; code: string }[], firstId: number): Promise<Flight> => {
      const trials = written.map(({ name, code }, i) => ({ id: firstId + i, name, code }));
      const refused = trials.filter(({ code }) => insideJob(code));
      folder.emit("trials", { trials: trials.map(({ id, name, code }) => ({ id, name, code })) });
      const marks = new Map<number, string>();
      const flush = () => {
        for (const [trial, text] of marks) folder.emit("inputs", { trial, marks: text });
        marks.clear();
      };
      const timer = setInterval(flush, 150);
      try {
        const results = await swarm.fly(trials.filter((trial) => !refused.includes(trial)), 250, (trial, { old, new: now }) => {
          const effect = effectOf(old, now);
          marks.set(trial, (marks.get(trial) ?? "") + (effect ? LETTERS[effect] : "."));
        });
        const reports = trials.map((trial) => {
          const result = results.find((other) => other.trial === trial.id);
          return result ? reduce(result) : { trial: trial.id, given: 0, marks: "", differences: [], reached: [], problem: `refused: ${insideJob(trial.code)}` };
        });
        for (const { trial, code } of results) if (code) trials.find(({ id }) => id === trial)!.code = code;
        return { trials, reports };
      } finally {
        clearInterval(timer);
        flush();
      }
    };
    const report = (flight: Flight) => flight.reports.map(({ trial, marks, differences, reached, problem }, i) => ({ trial, name: flight.trials[i].name, code: flight.trials[i].code, marks, inputs: marks.length, reached, problem, differences: differences.slice(0, 6).map(({ effect, count, example }) => ({ effect, count, x: cut(example.x, 200), old: cut(describeOutcome(example.old), 200), new: cut(describeOutcome(example.new), 200) })) }));
    const isInner = (difference: Difference) => usesInnerParts(flights().trials.find(({ id }) => id === difference.trial)!.code, context);
    const flights = (): Flight => {
      const [first, second] = [have<Flight>("flight"), have<Flight>("second-flight")];
      return { trials: [...first.trials, ...second.trials], reports: [...first.reports, ...second.reports] };
    };

    // ---------- the steps ----------
    const steps: Record<string, (context: ToolExecutionContext) => Promise<unknown>> = {};
    let birdsBack = 0;
    for (const angle of ANGLES) {
      const id = `huginn-${angle.id}`;
      steps[id] = async (run) => {
        const { trials } = await folder.once(id, async () => {
          try {
            return { trials: await askTrials(id, material, under(run)) };
          } catch (error) {
            // One bird that doesn't come back is no reason to give up. All of them would be.
            goOnWith(undefined)(error);
            folder.emit("say", { text: `The bird for ${angle.name} didn't come back: ${cut(error instanceof Error ? error.message : String(error), 160)}` });
            return { trials: [] };
          }
        });
        birdsBack++;
        folder.emit("bird", { bird: id, angle: angle.name, trials: trials.map(({ name }) => name) });
        return { trials: trials.length };
      };
    }
    steps["muninn-promises"] = async (run) => {
      sendScout().catch(() => {});
      const text = `# What the pull request says, line by line\n${lines.map((line, i) => `${i + 1}. ${line}`).join("\n")}`;
      const read = await folder.once<Reading>("muninn-reads", () => ravens.ask("muninn-reads", `${diffText}\n\n${text}`, readingSchema, under(run)));
      const claims = claimsOf(read, lines);
      folder.emit("promises", { claims });
      const promises = await folder.once<Promises>("muninn-promises", async () => {
        const asked = claims.filter(({ kind }) => kind === "changes").slice(0, 5);
        if (asked.length === 0) return { claims, trials: [] };
        const trials = await ravens.tell("muninn-promises", `${material}\n\n# The claims\n${describeClaims(asked)}`, (reply) => { const found = readClaimTrials(reply, asked); return found.length > 0 ? found : undefined; }, "I found no complete trial in that. Reply with a heading such as \"### Claim 1: what it shows\" and a Python code block for each claim, each with INPUTS and def run(x).", under(run)).catch(goOnWith([]));
        return { claims, trials };
      });
      return { claims: promises.claims.length };
    };
    steps.flight = async () => {
      const flight = await folder.once<Flight>("flight", async () => {
        const written = [...have<Promises>("muninn-promises").trials, ...ANGLES.flatMap((angle) => have<{ trials: { name: string; code: string }[] }>(`huginn-${angle.id}`).trials.map((trial) => ({ ...trial, name: `${angle.name}: ${trial.name}` })))];
        if (written.length === 0) throw new Error("None of the ravens came back with a trial. Resume the review to send them again.");
        written.push(...(await lifeTrials(comparison, context)).map((trial) => ({ ...trial, name: `state and copies: ${trial.name}` })));
        return fly(written, 1);
      });
      folder.emit("flight", { round: 1, reports: report(flight) });
      return { trials: flight.trials.length, inputs: flight.reports.reduce((sum, { marks }) => sum + marks.length, 0) };
    };
    // The strong models have few free requests and are often busy. Without them the review goes on, one view poorer.
    // The workflow goes on in rounds, and a round waits for its slowest step. So this search starts with the first round, outside
    // of it, and its own step only collects the result. It never fails, and a killed one is started again.
    let scouting: Promise<{ trials: { name: string; code: string }[] }> | undefined;
    const sendScout = () => (scouting ??= folder.once("huginn-scout", async () => {
      const paid = paidScout();
      let clock: NodeJS.Timeout | undefined;
      const late = new Promise<never>((_, reject) => { clock = setTimeout(() => reject(new Error(`no answer within ${SCOUT_SECONDS} seconds`)), SCOUT_SECONDS * 1000); });
      return { trials: await Promise.race([paid ? scout(material, paid) : askTrials("huginn-scout", material, trace), late]).finally(() => clearTimeout(clock)).catch((error: unknown) => {
        say(`Nobody was free to look for the likeliest breaks: ${cut(error instanceof Error ? error.message : String(error), 160)}`);
        return [];
      }) };
    }));
    steps["huginn-scout"] = async () => ({ trials: (await sendScout()).trials.length });
    /** Trials that didn't work go back once, with the error. */
    const mend = (run: ToolExecutionContext) => folder.once("huginn-mender", async () => {
      const { trials, reports } = have<Flight>("flight");
      // Whoever isn't back by then is left behind: the closer look is usually done, and somebody waits for the result.
      const timers: NodeJS.Timeout[] = [];
      const late = () => new Promise<{ name: string; code: string }[]>((resolve) => { timers.push(setTimeout(() => resolve([]), 90_000)); });
      const mended = await Promise.all(describeMisfits(trials, reports).map((text) => Promise.race([askTrials("huginn-mender", `${material}\n\n# Trials that didn't work\n${text}`, under(run)).catch(goOnWith([])), late()]))).finally(() => timers.forEach(clearTimeout));
      return { trials: mended.flat() };
    });
    steps["huginn-closer"] = async (run) => {
      const mending = mend(run);
      mending.catch(() => {}); // it is awaited below, unless the closer look fails first
      const closer = await folder.once("huginn-closer", async () => {
        const { trials, reports } = have<Flight>("flight");
        const text = describeRound(trials, reports, describeUnreached(comparison, new Set([...context.outside, ...reports.flatMap(({ reached }) => reached)])));
        if (!text) return { trials: [] };
        return { trials: await askTrials("huginn-closer", `${material}\n\n# The first round\n${text}`, under(run)).catch(goOnWith([])) };
      });
      const mended = await mending;
      folder.emit("bird", { bird: "huginn-closer", angle: "a closer look", trials: [...closer.trials, ...mended.trials].map(({ name }) => name) });
      return { trials: closer.trials.length + mended.trials.length };
    };
    steps["second-flight"] = async () => {
      const flight = await folder.once<Flight>("second-flight", async () => {
        const { trials: likely } = have<{ trials: { name: string; code: string }[] }>("huginn-scout");
        const trials = [...have<{ trials: { name: string; code: string }[] }>("huginn-closer").trials, ...(folder.saved<{ value: { trials: { name: string; code: string }[] } }>("huginn-mender")?.value.trials ?? []).map((trial) => ({ ...trial, name: `repaired: ${trial.name}` })), ...likely.map((trial) => ({ ...trial, name: `scout: ${trial.name}` }))];
        return trials.length === 0 ? { trials: [], reports: [] } : fly(trials.map((trial) => ({ ...trial, name: `closer look: ${trial.name}` })), have<Flight>("flight").trials.length + 1);
      });
      folder.emit("flight", { round: 2, reports: report(flight) });
      return { trials: flight.trials.length };
    };
    steps.settle = async () => {
      const settled = await folder.once<Difference[]>("settle", async () => {
        const { trials, reports } = flights();
        // The scout's trials aim at the likeliest breaks, and the ones made by code only do what the project's tests do. Their differences go first.
        const picked = pick(ofTheChange(reports), undefined, new Set(trials.filter(({ name }) => /scout: |every setting of /.test(name)).map(({ id }) => id)));
        const confirmed = await swarm.confirm(trials, picked);
        folder.emit("confirmed", { of: picked.length, confirmed: confirmed.length });
        // A trial made by code is as small as it gets, and so is a short input that somebody wrote. Leaving out a part of it
        // would only make a call that nobody writes, or lose the word that the change is about.
        const byCode = new Set(trials.filter(({ name }) => name.includes("every setting of ")).map(({ id }) => id));
        const asWritten = ({ trial, example }: Difference) => byCode.has(trial) || (example.origin === "given" && Boolean(example.plain) && example.x.length <= 80);
        const shrunk = await swarm.shrink(trials, confirmed.filter((one) => !asWritten(one)));
        const small = confirmed.flatMap((one) => (asWritten(one) ? [one] : shrunk.splice(0, 1)));
        const known = new Set<string>();
        return small.filter(({ example: { x, old, new: now } }) => {
          const key = JSON.stringify([x, old, now]);
          return !known.has(key) && known.add(key);
        });
      });
      folder.emit("settled", { differences: settled.map(({ trial, effect, count, example }, i) => ({ id: i + 1, trial, effect, count, x: cut(example.x, 400), old: cut(describeOutcome(example.old), 400), new: cut(describeOutcome(example.new), 400) })) });
      return { differences: settled.length };
    };
    // Three votes on one narrow question: which promise speaks of which input?
    steps["muninn-fit"] = async (run) => {
      const fits = await folder.once<number[][]>("muninn-fit", async () => {
        const differences = have<Difference[]>("settle");
        const claims = have<Promises>("muninn-promises").claims.filter(({ kind }) => kind === "changes");
        if (differences.length === 0 || claims.length === 0) return differences.map(({ others }) => [0, ...others.map(() => 0)]);
        const question = `${pullText}\n\n# Claims\n${describeClaims(claims)}\n\n# Inputs whose result changed\n${describeInputs(differences, flights().trials)}`;
        const votes = await Promise.allSettled((votesOnce() ? [1] : [1, 2, 3]).map((vote) => ravens.ask("muninn-fit", question, fitSchema, under(run))));
        const cast = votes.flatMap((vote) => (vote.status === "fulfilled" ? [vote.value] : []));
        if (cast.length === 0) throw (votes[0] as PromiseRejectedResult).reason;
        return countVotes(cast, differences, claims);
      });
      return { covered: fits.flat().filter((claim) => claim > 0).length, of: fits.flat().length };
    };
    steps.evidence = async () => {
      const { findings } = await folder.once<Evidenced>("evidence", async () => {
        const { trials } = flights();
        const { kept, findings } = assign(have<Difference[]>("settle"), have<number[][]>("muninn-fit"));
        const all = [...kept.map(({ difference }) => difference), ...findings.map(({ difference }) => difference)];
        const scripts = await swarm.scripts(trials, all);
        const dropped = droppedImports(comparison.diff);
        const evidenceOf = (difference: Difference, also: string[]): Evidence => {
          const { effect, count, example } = difference;
          const short = scripts.get(difference);
          const rest = { effect, count, also: also.map((x) => cut(x, 300)), ...(difference.seeded ? { seeded: true as const } : {}) };
          const note = difference.seeded ? SEEDED : "";
          return short
            ? { ...rest, x: cut(example.x, 600), script: note + short.script, checked: true, old: cut(seen(short.old), 600), new: cut(seen(short.new), 600) }
            : { ...rest, x: cut(example.x, 600), script: note + trials.find(({ id }) => id === difference.trial)!.code, checked: false, old: cut(describeOutcome(example.old), 600), new: cut(describeOutcome(example.new), 600) };
        };
        return {
          kept: kept.map(({ claim, difference, also }) => ({ claim, difference, evidence: evidenceOf(difference, also) })),
          findings: findings.map(({ difference, also }, i) => ({ id: i + 1, plain: plainTitle(difference), inner: isInner(difference), difference, evidence: evidenceOf(difference, also) })).map((finding) => ({ ...finding, hidden: usesPrivateModules(flights().trials.find(({ id }) => id === finding.difference.trial)!.code) || isAboutImport(dropped, finding.evidence.script, finding.evidence.old, finding.evidence.new) })),
        };
      });
      folder.emit("evidence", { findings: findings.length });
      return { findings: findings.length };
    };
    steps["muninn-judge"] = async (run) => {
      const { findings: judged } = await folder.once<{ findings: Judged[]; heard?: Heard[] }>("muninn-judge", async () => {
        const { findings } = have<Evidenced>("evidence");
        if (findings.length === 0) return { findings: [], heard: [] };
        const decisions = start.decisions.length > 0 ? `\n\n# Earlier decisions of the maintainers\n${start.decisions.map((text, i) => `${i + 1}. ${text}`).join("\n")}` : "";
        const list = findings.map(({ id, inner, evidence: { script, checked, x, old, new: now, also, seeded } }) => `Finding ${id}${inner ? " (uses inner parts of the library)" : ""}\nscript:\n${cut(script, 1500)}${checked ? "" : `\nwith x = ${x}`}\nbefore: ${old}\nafter: ${now}${also.length > 0 ? `\nalso changed for: ${also.map((one) => cut(one, 120)).join("  and  ")}` : ""}${seeded ? "\nThe old version gives the same answer in every run. The new one gives this one in some runs of Python and another in others." : ""}`);
        const said = `# The pull request's text\n${lines.map((line, i) => `${i + 1}. ${line}`).join("\n")}${describeRemoved(lines, comparison.diff)}\n\n# Findings\n${list.join("\n\n")}`;
        const speaks = speaking(have<Promises>("muninn-promises").claims, have<Reading>("muninn-reads"), lines);
        // Sonnet matched changes and promises already. A second opinion of a weaker model would only blur that.
        const votes = speaks.size === 0 || votesOnce() ? [] : await Promise.allSettled([1, 2].map(() => ravens.ask("muninn-heard", said, announcedSchema, under(run))));
        for (const vote of votes) if (vote.status === "rejected") goOnWith(undefined)(vote.reason);
        const cast = votes.flatMap((vote) => (vote.status === "fulfilled" ? [vote.value] : []));
        const heard = findings.flatMap(({ id, difference }) => { const line = announcedBy(cast, id, lines, difference.example); return line > 0 && speaks.has(lines[line - 1]) ? [{ id, quote: lines[line - 1] }] : []; });
        const { findings: verdicts } = await ravens.ask("muninn-judge", `${pullText}\n\n${cut(describeContext({ ...context, tests: [], imports: {} }), 12_000)}${decisions}\n\n# Findings\n${list.join("\n\n")}`, judgeSchema, under(run));
        return { findings: verdicts, heard };
      });
      return { judged: judged.length };
    };
    steps.report = async () => {
      const result = await folder.once<Report>("report", async () => {
        const { claims } = have<Promises>("muninn-promises");
        const { kept, findings } = have<Evidenced>("evidence");
        const { reports, trials } = flights();
        const { findings: judgements, heard = [] } = have<{ findings: Judged[]; heard?: Heard[] }>("muninn-judge");
        const sorted = sort(findings, judgements, start.decisions, heard);
        const surprises: Surprise[] = await Promise.all(sorted.surprises.map(async ({ finding: { id, plain, evidence }, judged, matters }) => {
          const { script, x, old, new: now, count, also } = evidence;
          const facts = `The same code ran on the old and on the new version of a library.\n\nCode:\n${script}\n\nInput: ${x}\nOld version: ${old}\nNew version: ${now}\n${count} inputs showed this difference.${also.length > 0 ? ` Others are ${also.join(" and ")}.` : ""}`;
          // Two checks for the model's sentence: code looks for every value it names, Future AGI for everything it claims.
          // A title names the input. Without a script that ran again nobody knows that its text tells the whole input.
          let wording: Wording = judged && evidence.checked && namesOnly(judged.title, facts) ? "unchecked" : "replaced";
          if (wording === "unchecked" && checkWording) {
            const { passed, reason } = await checkWording(judged!.title, facts);
            wording = passed === undefined ? "unchecked" : passed ? "supported" : "replaced";
            if (passed === false) folder.emit("wording", { sentence: judged!.title, reason });
          }
          const decision = judged && start.decisions[judged.decided_by - 1];
          return { id, title: wording === "replaced" ? plain : judged!.title, matters, input: judged?.input === "valid" ? "valid" : "odd", why: judged?.why ?? "", evidence, wording, ...(decision ? { decision } : {}) };
        }));
        const against = surprises.find(({ matters, decision }) => matters !== "low" && !decision);
        // The promise that nothing changes is the first thing a maintainer wants to know about.
        const promises: PromiseResult[] = [...claims].sort((a, b) => Number(b.whole ?? false) - Number(a.whole ?? false)).map((claim) => {
          if (claim.kind === "untestable") return { ...claim, verdict: "not tested", why: "" };
          // "Nothing changes" can be proven wrong by one input, and never proven right.
          if (claim.kind === "keeps" && !against) return { ...claim, verdict: "kept", why: "No input showed otherwise." };
          if (claim.kind === "keeps") return claim.whole ? { ...claim, verdict: "broken", why: `Something does change: ${against!.title}`, evidence: against!.evidence } : { ...claim, verdict: "not shown", why: "Something did change that it doesn't mention. Whether this promise covers that is for you to decide." };
          const shown = kept.find((one) => one.claim === claim.id);
          return shown ? { ...claim, verdict: "kept", why: "", evidence: shown.evidence } : { ...claim, verdict: "not shown", why: "No input showed this difference." };
        });
        const reached = new Set([...context.outside, ...reports.flatMap((one) => one.reached)]);
        const unreached = comparison.places.filter((_, index) => !reached.has(index)).map((place) => `${place.path}:${place.new[1] > 0 ? place.new[0] : `${place.old[0]} (removed)`}`);
        const inputs = reports.reduce((sum, { marks }) => sum + marks.length, 0);
        const settled = have<Difference[]>("settle");
        const skipped = Math.max(0, kindsOf(ofTheChange(reports)).size - pickedKinds(reports));
        return {
          title: start.title, ...(start.pull ? { pull: start.pull } : {}), baseSha: start.baseSha, headSha: start.headSha,
          ...headlineOf(promises, surprises, inputs, unreached.length + skipped), promises, surprises,
          minor: sorted.minor.map(({ id, plain, hidden, evidence }) => ({ id, title: heard.some((one) => one.id === id) ? `Announced (“${cut(heard.find((one) => one.id === id)!.quote, 90)}”): ${plain}` : hidden ? `Only inside the library: ${plain}` : plain, x: evidence.x })),
          skipped,
          counts: { inputs, changed: reports.reduce((sum, { marks }) => sum + [...marks].filter((mark) => mark !== "." && mark !== LETTERS.message && mark !== LETTERS.rounding).length, 0), trials: trials.length, differences: reports.reduce((sum, one) => sum + one.differences.length, 0), confirmed: settled.length },
          unreached, ...(Object.keys(environment.broken).length > 0 ? { note: `Part of the change can't be loaded here. ${Object.entries(environment.broken).slice(0, 3).map(([name, why]) => `${name}: ${why}`).join(" ")}${environment.note ? ` ${environment.note}` : ""}` } : {}), models: { ...(provider.answered ?? {}) },
        };
      });
      writeWhole(join(folder.path, "report.md"), markdown(result));
      const { findings } = have<Evidenced>("evidence");
      const { findings: judgements, heard = [] } = have<{ findings: Judged[]; heard?: Heard[] }>("muninn-judge");
      const { folded } = sort(findings, judgements, start.decisions, heard);
      const shown = new Set(result.surprises.map(({ id }) => id));
      const kept = new Set(result.promises.filter(({ kind, verdict }) => kind === "changes" && verdict === "kept").map(({ id }) => id));
      const findingOf = (trial: number, index: number) => {
        const found = findings.find(({ difference }) => difference.trial === trial && (difference.steps?.[0] ?? difference.inputs[0]) === index)?.id ?? 0;
        const whole = folded.get(found) ?? found;
        return shown.has(whole) ? whole : 0;
      };
      const links = linksOf(flights().reports, have<Difference[]>("settle"), have<number[][]>("muninn-fit"), findingOf).filter(({ owner }) => owner > 0 || kept.has(-owner));
      folder.emit("report", { report: result, links });
      return { headline: result.headline };
    };
    steps.comment = async () => {
      const answer = options.answer ?? { comment: [], intended: [], post: false };
      const done = await folder.once("comment", async () => {
        const result = have<Report>("report");
        for (const { id, reason } of answer.intended) {
          const surprise = result.surprises.find((one) => one.id === id);
          if (surprise) await options.remember?.(`Intended: ${surprise.title}${reason ? ` Reason: ${reason}` : ""}`);
        }
        const body = answer.comment.length > 0 ? answer.text || markdown(result, { surprises: answer.comment }) : undefined;
        if (body) writeWhole(join(folder.path, "comment.md"), body);
        const link = body && answer.post && options.post ? await options.post(body) : undefined;
        return { ...(body ? { body } : {}), ...(link ? { link } : {}), remembered: answer.intended.length };
      });
      folder.emit("decided", done);
      return { posted: Boolean(done.link) };
    };

    // ---------- the workflow ----------
    const first = [...ANGLES.map(({ id }) => `huginn-${id}`), "muninn-promises"];
    const chain = ["flight", "huginn-closer", "huginn-scout", "second-flight", "settle", "muninn-fit", "evidence", "muninn-judge", "report"];
    const names = [...first, ...chain];
    const tools = new ToolRegistry();
    for (const [name, execute] of Object.entries(steps)) tools.register(tool({ name: `ravens_${name.replaceAll("-", "_")}`, description: `Review step: ${name}`, inputSchema: { review: "string" }, annotations: { idempotent: true }, execute: async (_input: unknown, run: ToolExecutionContext) => (await execute(run)) as never }));
    const node = (name: string) => toolStep(name, `ravens_${name.replaceAll("-", "_")}`, { arguments: { review: "{{input.review}}" } });
    const { workflow } = defineWorkflow({
      id: "two-ravens-review", name: "Two Ravens review", outputNodeId: "final",
      steps: [inputStep(), ...names.map(node), waitStep("maintainer", { resumeKey: "maintainer", reason: "The maintainer decides what is posted." }), node("comment"), outputStep("final", { inputFrom: "nodes.comment.content" })],
      edges: [
        ...first.flatMap((name) => [workflowEdge("input", name), workflowEdge(name, "flight")]),
        ...chain.slice(1).map((name, i) => workflowEdge(chain[i], name)),
        workflowEdge("report", "maintainer"), workflowEdge("maintainer", "comment"), workflowEdge("comment", "final"),
      ],
    });
    const file = join(folder.path, "checkpoint.json");
    // The runtime sends every event to Future AGI by itself when the keys are set. This only notes the steps' span ids.
    const sink = new InMemoryTraceSink();
    const keep = sink.record.bind(sink);
    sink.record = (event) => {
      if (event.kind === "tool.started") stepSpans.set(String(event.data.callId), hex(traceEventSpanId(event), 16));
      return keep(event);
    };
    const runner = new AgentWorkflowRunner({
      runtime: new OmegaRuntime({ tools, providers: new ProviderRegistry(), trace: sink }), agents: [], journal: false,
      // The runner waits for this, so each checkpoint is on disk before the next round starts.
      onEvent: (event) => { if (event.kind === "workflow.checkpointed") writeWhole(file, JSON.stringify(event.checkpoint)); },
    });
    const input = { input: { review: folder.id }, traceParent: trace, ...(options.answer ? { metadata: { workflowResumes: { maintainer: options.answer as never } } } : {}) };
    const checkpoint = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as AgentWorkflowCheckpoint) : undefined;
    const run = checkpoint ? await runner.resume(workflow, input, { checkpoint }) : await runner.run(workflow, input);
    if (run.status === "failed") throw new Error(failureOf(run.output));
    await sendTop(folder, trace);
    return run.status === "waiting" ? "waiting" : "done";
  } catch (error) {
    folder.emit("failed", { text: error instanceof Error ? error.message : String(error) });
    throw error;
  } finally {
    comparison.close();
    unlock();
  }
}

function failureOf(output: unknown): string {
  const error = (output as { error?: unknown } | undefined)?.error;
  return typeof error === "string" ? error : ((error as { message?: string } | undefined)?.message ?? "The review stopped");
}

/** Tells the agents what they can't use. */
const describeBroken = ({ broken }: Environment) => (Object.keys(broken).length === 0 ? "" : `\n\n# Importing these fails. Leave them out, or remove the cause in the trial first, for example by setting an environment variable\n${Object.entries(broken).map(([name, why]) => `${name}: ${why}`).join("\n")}`);

/** How many kinds of difference got a place among the ones that were looked at. */
const pickedKinds = (reports: TrialReport[]) => kindsOf(pick(ofTheChange(reports))).size;

/** Names that a changed module imported for itself and doesn't any more, such as List from typing. A package's __init__.py offers what it imports. */
export function droppedImports(diff: string): string[] {
  const names = (sign: string, text: string) => new Set([...text.matchAll(new RegExp(`^\\${sign}\\s*(?:from\\s+(?!\\.)[\\w.]+\\s+)?import\\s+([^#\\n(]+)`, "gm"))].flatMap((match) => match[1].split(",").map((name) => name.trim().split(/\s+as\s+/).at(-1)!.split(".")[0]).filter(Boolean)));
  return diff.split(/^(?=diff --git )/m).filter((part) => !/^\+\+\+ .*__init__\.py/m.test(part)).flatMap((part) => { const now = names("+", part); return [...names("-", part)].filter((name) => !now.has(name)); });
}
/** Whether a finding is only about such a name being gone. */
export const isAboutImport = (names: string[], script: string, old: string, now: string): boolean =>
  names.some((name) => new RegExp(`(?:module '[\\w.]+' has no attribute|cannot import name) '${name}'`).test(now) || (/\bhasattr\(/.test(script) && new RegExp(`['"]${name}['"]`).test(script) && /True/.test(old) && /False/.test(now)));

export interface Finding { id: number; /** A title that code wrote. */ plain: string; inner: boolean; /** Seen only through a private module, so no caller can meet it. */ hidden?: boolean; evidence: Evidence; difference: Difference }
/** A finding that a line of the text announces after all. It's listed with the small ones and never dropped. */
export interface Heard { id: number; quote: string }
export interface Evidenced { kept: { claim: number; evidence: Evidence; difference: Difference }[]; findings: Finding[] }

/** The most telling example first: the worst effect, then one that somebody wrote, then a short one. */
const telling = (a: Difference, b: Difference) =>
  EFFECTS.indexOf(a.effect) - EFFECTS.indexOf(b.effect) || Number(Boolean(b.example.plain)) - Number(Boolean(a.example.plain)) || a.example.x.length - b.example.x.length;

/**
 * Gives every changed input to the promise that speaks of it, or to nobody. `fits` has a row for each difference and a
 * number for each of its inputs: the promise, or 0. Inputs that changed along with a promise, but that it doesn't speak
 * of, are its side effects. They become one finding of their own.
 */
export function assign(differences: Difference[], fits: number[][]): { kept: { claim: number; difference: Difference; also: string[] }[]; findings: { difference: Difference; also: string[] }[] } {
  const promised = new Map<number, Difference[]>();
  const beside = new Map<string, Difference[]>();
  const findings: { difference: Difference; also: string[] }[] = [];
  differences.forEach((difference, i) => {
    const flights = [difference.example, ...difference.others];
    const claims = flights.map((_, j) => fits[i]?.[j] ?? 0);
    const single = (flight: Flight_): Difference => (flight === difference.example ? { ...difference, others: [] } : { ...(difference.seeded ? { seeded: true as const } : {}), trial: difference.trial, count: difference.count, inputs: [flight.index], example: flight, others: [], effect: effectOf(flight.old, flight.new) ?? difference.effect });
    if (claims.every((claim) => claim === 0)) return void findings.push({ difference: { ...difference, others: [] }, also: difference.others.map(({ x }) => x) });
    flights.forEach((flight, j) => {
      const one = single(flight);
      if (claims[j] > 0) promised.set(claims[j], [...(promised.get(claims[j]) ?? []), one]);
      else {
        const key = `${claims.find((claim) => claim > 0)} ${one.example.new.kind} ${one.example.new.type ?? ""}`;
        beside.set(key, [...(beside.get(key) ?? []), one]);
      }
    });
  });
  const lead = (list: Difference[]) => {
    const [first, ...rest] = [...list].sort(telling);
    return { difference: first, also: rest.slice(0, 3).map(({ example }) => example.x) };
  };
  return {
    kept: [...promised].map(([claim, list]) => ({ claim, ...lead(list) })),
    findings: [...[...beside.values()].map(lead), ...findings.sort((a, b) => telling(a.difference, b.difference))],
  };
}

/**
 * Decides what a person has to see. The model says what matters, but it can't make anything measured disappear: what it
 * leaves out or plays down is listed as small, and an error or lost data is never small.
 */
export function sort(findings: Finding[], verdicts: Judged[], decisions: string[], heard: Heard[] = []): { surprises: { finding: Finding; judged?: Judged; matters: "high" | "medium" | "low" }[]; minor: Finding[]; /** Findings that repeat another one, and which. */ folded: Map<number, number> } {
  const folded = new Map<number, number>();
  const surprises: { finding: Finding; judged?: Judged; matters: "high" | "medium" | "low" }[] = [];
  const minor: Finding[] = [];
  const places = new Map<number, "shown" | "minor">();
  // What the text announces goes last, so that nothing unannounced is folded into it.
  const announced = findings.filter(({ id }) => heard.some((one) => one.id === id));
  for (const finding of findings.filter((one) => !announced.includes(one))) {
    const { id, inner, hidden, evidence } = finding;
    const judged = verdicts.find((one) => one.id === id);
    const loud = ["breaks", "hangs", "loses"].includes(evidence.effect);
    // The same error on another input is the same story, whatever the judge says about it.
    const twin = surprises.some(({ finding: other }) => other.evidence.effect === evidence.effect && loud && other.evidence.new === evidence.new) ? "shown" : judged && judged.same_as > 0 && judged.same_as < id ? places.get(judged.same_as) : undefined;
    if (twin) {
      const same = loud ? surprises.find(({ finding: other }) => other.evidence.effect === evidence.effect && other.evidence.new === evidence.new)?.finding.id : undefined;
      const into = same ?? judged!.same_as;
      folded.set(id, folded.get(into) ?? into);
      places.set(id, twin);
      continue;
    }
    const matters = !judged ? (loud ? "medium" : "low") : loud && (judged.matters === "low" || judged.input === "invalid") ? "medium" : judged.matters;
    // Inner parts may change, as long as what the library offers to its users behaves the same.
    // What worked and is broken now was valid enough for somebody. It only goes behind the clearer findings.
    const small = (judged?.input === "invalid" && !loud) || matters === "low" || hidden || (inner && findings.some((other) => !other.inner));
    places.set(id, small ? "minor" : "shown");
    if (small) minor.push(finding);
    else surprises.push({ finding, ...(judged ? { judged } : {}), matters });
  }
  surprises.sort((a, b) => MATTERS.indexOf(a.matters) - MATTERS.indexOf(b.matters) || EFFECTS.indexOf(a.finding.evidence.effect) - EFFECTS.indexOf(b.finding.evidence.effect));
  return { surprises: surprises.slice(0, 5), minor: [...announced, ...minor, ...surprises.slice(5).map(({ finding }) => finding)], folded };
}
