// The comment as the server writes it (markdown() in src/report.ts), so that a person sees the exact text before it's
// posted. tests/web.test.ts holds the two against each other.

function block(text, language = "") {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${language}\n${text}\n${fence}`;
}
const inline = (text) => text.replace(/[\r\n]+/g, " ").replace(/([\\*_[\]<>|])/g, "\\$1");
const code = (text, length) => `\`${text.replaceAll("`", "'").replace(/\s+/g, " ").slice(0, length)}\``;

function proof({ x, old, new: now, count, script, checked, also }) {
  return `${block(`before: ${old}\nafter:  ${now}`)}\n${checked ? "" : `\nFor an input that prints as \`${x.replaceAll("`", "'").slice(0, 300)}\`:\n`}\n${block(script.trim(), "python")}\n${also.length > 0 ? `\nAlso for ${also.slice(0, 2).map((one) => code(one, 90)).join(" and ")}.` : count > 1 ? `\n${count} of the tried inputs show this.` : ""}`.trim();
}

const VERDICT = { kept: "✅ shown", broken: "❌ not true", "not shown": "❔ not shown", "not tested": "➖ can't be tested by running it" };

const note = ({ wording }) => (wording === "unchecked" ? " _This sentence could not be checked against the evidence._" : "");
/** The part of the comment about one finding. */
export const sectionOf = (surprise) => `### ${inline(surprise.title)}\n\n${surprise.decision ? `The decision: ${inline(surprise.decision)}\n\n` : surprise.why ? `${inline(surprise.why)}${note(surprise)}\n\n` : ""}${proof(surprise.evidence)}`;

/** The comment about the findings with these numbers. `edited` holds the parts that a person rewrote. */
export function commentOf(report, ids, edited = new Map()) {
  const surprises = report.surprises.filter(({ id }) => ids.includes(id));
  const section = (surprise) => edited.get(surprise.id)?.trim() || sectionOf(surprise);
  const parts = ["# Two Ravens:", `**${report.headline}**`];
  if (report.promises.length > 0) {
    parts.push(`## What it promises\n\n${report.promises.map(({ quote, verdict, why, evidence, kind }) => `- ${VERDICT[verdict]}: “${inline(quote)}”${why && verdict !== "not tested" ? `. ${inline(why)}` : ""}${evidence && verdict !== "not shown" && kind === "changes" ? `\n  - input: ${code(evidence.x, 160)}\n  - before: ${code(evidence.old, 160)}\n  - after: ${code(evidence.new, 160)}` : ""}`).join("\n")}`);
  }
  const open = surprises.filter(({ decision }) => !decision);
  if (open.length > 0) parts.push("## What it doesn't mention", ...open.map(section));
  const decided = surprises.filter(({ decision }) => decision);
  if (decided.length > 0) parts.push("## Covered by your earlier decisions", ...decided.map(section));
  if (report.unreached.length > 0) parts.push(`Not checked, because no input ran it: ${report.unreached.map((place) => `\`${place}\``).join(", ")}.`);
  if (report.skipped > 0) parts.push(`${report.skipped === 1 ? "One more kind of difference was" : `${report.skipped} more kinds of difference were`} seen but not looked at closely, because there were too many.`);
  if (report.note) parts.push(`Note: ${report.note}`);
  parts.push(`<sub>${report.counts.inputs.toLocaleString("en")} inputs ran on the old version (${report.baseSha.slice(0, 7)}) and the new one (${report.headSha.slice(0, 7)}). This covers what was tried, and doesn't prove that nothing else changed.</sub>`);
  return `${parts.join("\n\n")}\n`;
}
