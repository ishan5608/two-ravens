import type { Claim } from "./muninn.ts";
import type { Effect } from "./swarm.ts";

export interface Evidence {
  effect: Effect;
  /** How many inputs showed it. */
  count: number;
  /** The smallest input that shows it, and what each version did with it. */
  x: string;
  old: string;
  new: string;
  /** A script that shows it, made by code. `checked` means that it ran on both versions and printed `old` and `new`. */
  script: string;
  checked: boolean;
  /** More inputs of the same kind. */
  also: string[];
  /** It shows in some runs of Python and not in others. The script says how to see it. */
  seeded?: true;
}

/** Whether Future AGI's eval found the sentence supported by the evidence. */
export type Wording = "supported" | "replaced" | "unchecked";

export interface PromiseResult extends Claim {
  verdict: "kept" | "broken" | "not shown" | "not tested";
  why: string;
  evidence?: Evidence;
}

export interface Surprise {
  id: number;
  title: string;
  matters: "high" | "medium" | "low";
  /** valid: the documentation or tests allow the input. odd: nothing speaks against it and the old version handled it. */
  input: "valid" | "odd";
  why: string;
  evidence: Evidence;
  wording: Wording;
  /** The maintainers' earlier decision that covers it. */
  decision?: string;
}

export interface Report {
  title: string;
  pull?: string;
  baseSha: string;
  headSha: string;
  headline: string;
  /** good: does what it says and nothing else was seen. bad: something needs a person's eyes. open: not enough was tested. */
  mood: "good" | "bad" | "open";
  promises: PromiseResult[];
  surprises: Surprise[];
  /** Differences only for inputs nobody should pass, or in the wording of messages. */
  minor: { id: number; title: string; x: string }[];
  counts: { inputs: number; /** Inputs with another result, apart from wording. */ changed: number; trials: number; differences: number; confirmed: number };
  /** Kinds of difference that nobody looked at closely, because there were too many. */
  skipped: number;
  /** Changed code that no input ran. The review says nothing about it. */
  unreached: string[];
  note?: string;
  models: Record<string, number>;
}

/** Says what was found, never more: trying many inputs can't prove that nothing else changed. */
export function headlineOf(promises: PromiseResult[], surprises: Surprise[], inputs: number, open_: number): { headline: string; mood: Report["mood"] } {
  const open = surprises.filter(({ decision }) => !decision);
  const loud = open.filter(({ matters }) => matters !== "low");
  const broken = promises.filter(({ verdict }) => verdict === "broken");
  const testable = promises.filter(({ kind }) => kind === "changes");
  const things = (count: number) => (count === 1 ? "one thing" : `${count} things`);
  const all = `${inputs.toLocaleString("en")} inputs`;
  const missing = testable.length - testable.filter(({ verdict }) => verdict === "kept").length;
  if (inputs === 0) return { headline: "No input could run this change, so there is nothing to say about it.", mood: "open" };
  if (loud.length > 0) {
    const changes = `${things(loud.length)} it doesn't mention`;
    if (broken.some(({ kind }) => kind === "keeps")) return { headline: `Says nothing changes, but ${things(loud.length)} ${loud.length === 1 ? "does" : "do"}.`, mood: "bad" };
    if (testable.length > 0 && missing === 0) return { headline: `Does what it says, but also changes ${changes}.`, mood: "bad" };
    return { headline: `Changes ${changes}.${missing > 0 ? ` ${missing === 1 ? "One thing" : `${missing} things`} it claims didn't show up.` : ""}`, mood: "bad" };
  }
  const rest = open.length > 0 ? `Only ${open.length === 1 ? "a small change" : "small changes"} beyond that.` : `Nothing else found in ${all}.`;
  if (testable.length === 0) return { headline: open.length > 0 ? `Only ${open.length === 1 ? "a small change" : "small changes"} in ${all}.` : `Found no change for callers in ${all}.`, mood: open_ > 0 ? "open" : "good" };
  if (missing === testable.length) return { headline: testable.length === 1 ? `What it claims didn't show up in ${all}.` : `None of the ${testable.length} things it claims showed up in ${all}.`, mood: "open" };
  if (missing > 0) return { headline: `${testable.length - missing} of ${testable.length} things it claims showed up. ${rest}`, mood: "open" };
  return { headline: `Does what it says. ${rest}`, mood: "good" };
}

function block(text: string, language = ""): string {
  // A longer fence than any in the text, so observed output can't break out of the block.
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${language}\n${text}\n${fence}`;
}
const inline = (text: string) => text.replace(/[\r\n]+/g, " ").replace(/([\\*_[\]<>|])/g, "\\$1");

function proof({ x, old, new: now, count, script, checked, also }: Evidence): string {
  return `${block(`before: ${old}\nafter:  ${now}`)}\n${checked ? "" : `\nFor an input that prints as \`${x.replaceAll("`", "'").slice(0, 300)}\`:\n`}\n${block(script.trim(), "python")}\n${also.length > 0 ? `\nAlso for ${also.slice(0, 2).map((one) => `\`${one.replaceAll("`", "'").replace(/\s+/g, " ").slice(0, 90)}\``).join(" and ")}.` : count > 1 ? `\n${count} of the tried inputs show this.` : ""}`.trim();
}

const VERDICT = { kept: "✅ shown", broken: "❌ not true", "not shown": "❔ not shown", "not tested": "➖ can't be tested by running it" };

/** The report as Markdown. Results come from running the code; only the sentences are the model's words. */
export function markdown(report: Report, only?: { surprises: number[] }): string {
  const surprises = report.surprises.filter(({ id }) => !only || only.surprises.includes(id));
  const note = ({ wording }: { wording?: Wording }) => (wording === "unchecked" ? " _This sentence could not be checked against the evidence._" : "");
  const parts = [`# Two Ravens: ${only ? "" : inline(report.title)}`.trim(), `**${report.headline}**`];
  if (report.promises.length > 0) {
    parts.push(`## What it promises\n\n${report.promises.map(({ quote, verdict, why, evidence, kind }) => `- ${VERDICT[verdict]}: “${inline(quote)}”${why && verdict !== "not tested" ? `. ${inline(why)}` : ""}${evidence && verdict !== "not shown" && kind === "changes" ? `\n  - input: \`${evidence.x.replaceAll("`", "'").replace(/\s+/g, " ").slice(0, 160)}\`\n  - before: \`${evidence.old.replaceAll("`", "'").replace(/\s+/g, " ").slice(0, 160)}\`\n  - after: \`${evidence.new.replaceAll("`", "'").replace(/\s+/g, " ").slice(0, 160)}\`` : ""}`).join("\n")}`);
  }
  const open = surprises.filter(({ decision }) => !decision);
  if (open.length > 0) parts.push("## What it doesn't mention", ...open.map((surprise) => `### ${inline(surprise.title)}\n\n${surprise.why ? `${inline(surprise.why)}${note(surprise)}\n\n` : ""}${proof(surprise.evidence)}`));
  const decided = surprises.filter(({ decision }) => decision);
  // Shown, never hidden: the agent judged that the decision fits, and it can be wrong.
  if (decided.length > 0) parts.push("## Covered by your earlier decisions", ...decided.map((surprise) => `### ${inline(surprise.title)}\n\nThe decision: ${inline(surprise.decision!)}\n\n${proof(surprise.evidence)}`));
  if (!only && report.minor.length > 0) parts.push(`<details><summary>${report.minor.length === 1 ? "1 small or unusual difference" : `${report.minor.length} small or unusual differences`}</summary>\n\n${report.minor.map(({ title }) => `- ${inline(title)}`).join("\n")}\n\n</details>`);
  if (report.unreached.length > 0) parts.push(`Not checked, because no input ran it: ${report.unreached.map((place) => `\`${place}\``).join(", ")}.`);
  if (report.skipped > 0) parts.push(`${report.skipped === 1 ? "One more kind of difference was" : `${report.skipped} more kinds of difference were`} seen but not looked at closely, because there were too many.`);
  if (report.note) parts.push(`Note: ${report.note}`);
  parts.push(`<sub>${report.counts.inputs.toLocaleString("en")} inputs ran on the old version (${report.baseSha.slice(0, 7)}) and the new one (${report.headSha.slice(0, 7)}). This covers what was tried, and doesn't prove that nothing else changed.</sub>`);
  return `${parts.join("\n\n")}\n`;
}
