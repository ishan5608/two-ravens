import { placeName, type Review } from "./review.ts";
import { describe } from "./verdict.ts";

const ANNOUNCED = {
  yes: "The pull request warns callers about this.",
  no: "The pull request doesn't warn callers about this. Is it intended?",
  unclear: "It isn't clear whether this is intended. Is it?",
};

function block(text: string, language = ""): string {
  // A longer fence than any in the text, so observed output can't break out of the block.
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${language}\n${text}\n${fence}`;
}

/** The review as Markdown. The results come from the receipts; only the titles are the model's words. */
export function render(review: Review): string {
  const evidence = (probe: number) => {
    const receipt = review.receipts[probe - 1];
    return `${block(`old: ${describe(receipt.base[0])}\nnew: ${describe(receipt.head[0])}`)}\n\nThe probe that shows it:\n\n${block(receipt.probe.trim(), "python")}`;
  };
  const wording = (finding: Review["findings"][number]) => (finding.wording === "unavailable" ? " _This title could not be checked against the evidence._" : finding.wording === "replaced" ? " _The agent's own title didn't match the evidence, so it was removed._" : "");
  const parts = [`# Two Ravens: ${review.baseSha.slice(0, 7)} → ${review.headSha.slice(0, 7)}`];
  if (!review.finished) parts.push("**This review is incomplete:** the agent stopped before it reported.");
  for (const finding of review.findings.filter((other) => !other.decision)) parts.push(`## ${finding.title}`, ANNOUNCED[finding.announced] + wording(finding), evidence(finding.probe));
  for (const probe of review.unreported) parts.push(`## Probe ${probe} also shows a difference`, "The agent didn't explain this one.", evidence(probe));
  // Shown last, never hidden: the agent judged that the decision fits, and it can be wrong.
  for (const finding of review.findings.filter((other) => other.decision)) parts.push(`## Covered by an earlier decision: ${finding.title}`, `The decision: ${finding.decision}${wording(finding)}`, evidence(finding.probe));
  if (review.note) parts.push(`Note: ${review.note}`);
  const count = (verdict: string) => review.receipts.filter((receipt) => receipt.verdict === verdict).length;
  const places = review.unreached.map((place) => `\`${placeName(place)}\``).join(", ");
  if (count("changed") === 0 && review.receipts.some((receipt) => receipt.reached.length > 0)) {
    parts.push("No behaviour change found. That covers only what was probed, and doesn't mean the change is safe.");
  } else if (count("changed") === 0) {
    parts.push("**No probe ran the changed code, so this review can't say whether behaviour changed.**");
  }
  const untested = (review.plan ?? []).filter(({ probes }) => probes.length === 0);
  if (untested.length > 0) parts.push(`Planned but not tested:\n\n${untested.map(({ behaviour }) => `- ${behaviour.replace(/\s+/g, " ")}`).join("\n")}`);
  if (places) parts.push(`Not checked, because no probe ran it: ${places}.`);
  parts.push(`${review.receipts.length} probes: ${count("changed")} changed, ${count("same")} the same, ${count("unstable") + count("invalid-probe")} unusable. Model: ${review.model}.`);
  return parts.join("\n\n") + "\n";
}
