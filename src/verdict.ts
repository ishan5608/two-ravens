/** What one run of a probe observed. */
export type Outcome =
  | { kind: "returned"; text: string }
  | { kind: "raised" | "load-error"; type: string; text: string }
  | { kind: "timeout" }
  | { kind: "crashed"; exitCode: number };

export type Verdict =
  /** Both sides are stable and differ. The only verdict that may become a finding. */
  | "changed"
  | "same"
  /** One side gave different answers between runs, so a difference proves nothing. */
  | "unstable"
  /** The probe doesn't work on the old code, so there is nothing to compare with. */
  | "invalid-probe";

const same = (a: Outcome, b: Outcome) => JSON.stringify(a) === JSON.stringify(b);
const stable = (runs: Outcome[]) => runs.every((run) => same(run, runs[0]));

export function judge(base: Outcome[], head: Outcome[]): Verdict {
  if (base.length < 2 || head.length < 2) throw new Error("A verdict needs at least two runs on each side");
  if (base.some((run) => run.kind === "load-error")) return "invalid-probe";
  if (!stable(base) || !stable(head)) return "unstable";
  return same(base[0], head[0]) ? "same" : "changed";
}

export function describe(outcome: Outcome): string {
  switch (outcome.kind) {
    case "returned": return `returned ${outcome.text}`;
    case "raised": return `raised ${outcome.type}: ${outcome.text}`;
    case "load-error": return `could not load: ${outcome.type}: ${outcome.text}`;
    case "timeout": return "did not finish in time";
    case "crashed": return `crashed with exit code ${outcome.exitCode}`;
  }
}
