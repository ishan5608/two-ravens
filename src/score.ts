import type { Review } from "./review.ts";

export interface BlindCase {
  id: string;
  project: string;
  commit: string;
  kind: "regression" | "clean" | "announced";
  /** seen: used while building the agent. dev: for improving it. held-out: only for the final score. */
  split: "seen" | "dev" | "held-out";
  /** For a regression: the project's own later fix. */
  repairedBy?: string;
  note: string;
}

/**
 * right       regression: reported the known break as a surprise. clean: ran the change and found nothing.
 *             announced: found the change and saw that the pull request warns about it.
 * downplayed  proved the known break, but called it announced
 * other       proved a change, but not the known break. A person has to read it
 * alarm       proved a change in a clean pull request. A person has to read it: it can be real
 * missed      ran the change and proved nothing
 * unchecked   no probe ran the change, and the review says so
 * unfinished  stopped without a report
 */
export type Score = "right" | "downplayed" | "other" | "alarm" | "missed" | "unchecked" | "unfinished";

export async function scoreOf(item: BlindCase, review: Review, isKnownBreak: (probe: string) => Promise<boolean>): Promise<Score> {
  if (!review.finished) return "unfinished";
  const changed = review.receipts.some((receipt) => receipt.verdict === "changed");
  if (!changed) {
    if (!review.receipts.some((receipt) => receipt.reached.length > 0)) return "unchecked";
    return item.kind === "clean" ? "right" : "missed";
  }
  if (item.kind === "clean") return "alarm";
  if (item.kind === "announced") return review.findings.some((finding) => finding.announced === "yes") ? "right" : "other";
  let known = false;
  for (const finding of review.findings) {
    if (!(await isKnownBreak(review.receipts[finding.probe - 1].probe))) continue;
    if (finding.announced !== "yes") return "right";
    known = true;
  }
  return known ? "downplayed" : "other";
}
