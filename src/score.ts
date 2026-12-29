import type { Report } from "./report.ts";
import { effectOf, type Effect, type Flight } from "./swarm.ts";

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
 * right    regression: the known break is among the surprises. clean: no surprise that matters.
 *          announced: the change is shown as a promise that was kept, and nothing else is reported.
 * promised the known break was found, but taken for something the pull request announces
 * minor    the known break was found, but not thought worth reporting
 * other    regression: something else was reported, not the known break. A person has to read it: it can be real
 * alarm    clean or announced: a surprise that matters. A person has to read it: it can be real
 * missed   nothing was found
 * open     no input could run the change, and the report says so
 */
export type Score = "right" | "promised" | "minor" | "other" | "alarm" | "missed" | "open";

const RANK: Effect[] = ["breaks", "hangs", "loses", "value", "error type", "adds", "order", "side effect", "shape", "works now", "rounding", "message"];

/** Whether the project's later fix is about this difference: it changes the result, back to the old one or closer to it. */
export function isRepaired(difference: Flight, repair: Flight | undefined): boolean {
  const changed = repair && effectOf(repair.old, repair.new);
  if (!repair || !changed || changed === "message") return false;
  const left = effectOf(difference.old, repair.new);
  return !left || RANK.indexOf(left) > RANK.indexOf(effectOf(difference.old, difference.new)!);
}

/** `known` are the findings that the project's later fix is about. `promised` says whether a kept promise is one too. */
export function scoreOf(kind: BlindCase["kind"], report: Report, known: number[], promised: boolean): Score {
  const loud = report.surprises.filter(({ matters }) => matters !== "low");
  if (report.counts.inputs === 0) return "open";
  if (kind === "clean") return loud.length > 0 ? "alarm" : "right";
  if (kind === "announced") return loud.length > 0 ? "alarm" : report.promises.some((promise) => promise.kind === "changes" && promise.verdict === "kept") ? "right" : "missed";
  if (report.surprises.some(({ id }) => known.includes(id))) return "right";
  if (known.length > 0) return "minor";
  if (promised) return "promised";
  return loud.length > 0 ? "other" : "missed";
}
