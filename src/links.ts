import { LETTERS, type TrialReport } from "./flock.ts";
import { kindsOf, type Difference } from "./swarm.ts";

/** Inputs of one trial that belong to a finding (its number) or to a kept promise (minus its number). `marks` are places in the trial's row of marks. */
export interface Link { owner: number; trial: number; marks: number[] }

/**
 * Which inputs belong to what. The check looks closely at a few inputs of every kind of difference: same effect, same
 * errors, same changed lines. When all of them went to the same finding or promise, the whole kind belongs to it, in
 * every trial. When a kind was split, the same goes for each trial alone, and after that only for single inputs.
 * `fits` names the promise of each input of each settled difference, or 0. `findingOf` gives the finding for an input
 * that no promise speaks of, or 0 when it isn't among the findings shown.
 */
export function linksOf(reports: TrialReport[], settled: Difference[], fits: number[][], findingOf: (trial: number, index: number) => number): Link[] {
  const kinds = [...kindsOf(reports.flatMap((report) => report.differences)).values()];
  const owners = new Map<Difference[], { owner: number; trial: number; index: number }[]>();
  settled.forEach((difference, i) => {
    // The example may have been made smaller since. Its first step is the input it started from.
    [difference.steps?.[0] ?? difference.inputs[0], ...difference.others.map(({ index }) => index)].forEach((index, j) => {
      const kind = kinds.find((list) => list.some((one) => one.trial === difference.trial && one.inputs.includes(index)));
      const claim = fits[i]?.[j] ?? 0;
      if (kind) owners.set(kind, [...(owners.get(kind) ?? []), { owner: claim > 0 ? -claim : findingOf(difference.trial, difference.steps?.[0] ?? difference.inputs[0]), trial: difference.trial, index }]);
    });
  });
  const inputs = new Map<string, { owner: number; trial: number; indexes: Set<number> }>();
  const add = (owner: number, trial: number, indexes: number[]) => {
    if (owner === 0) return;
    const key = `${owner} ${trial}`;
    const known = inputs.get(key) ?? { owner, trial, indexes: new Set() };
    for (const index of indexes) known.indexes.add(index);
    inputs.set(key, known);
  };
  for (const [kind, seen] of owners) {
    if (seen.every(({ owner }) => owner === seen[0].owner)) for (const { trial, inputs: all } of kind) add(seen[0].owner, trial, all);
    else for (const { trial, inputs: all } of kind) {
      // The kind was split. A trial's own inputs can still agree. If not, only the promises of single inputs are sure.
      const own = seen.filter((one) => one.trial === trial && all.includes(one.index));
      if (own.length > 0 && own.every(({ owner }) => owner === own[0].owner)) add(own[0].owner, trial, all);
      else for (const { owner, index } of own) if (owner < 0) add(owner, trial, [index]);
    }
  }
  return [...inputs.values()].flatMap(({ owner, trial, indexes }) => {
    const report = reports.find((one) => one.trial === trial)!;
    const effects = new Map(report.differences.flatMap((one) => one.inputs.map((index) => [index, one.effect] as const)));
    const marks = [...indexes].map((index) => (report.order ? report.order.indexOf(index) : index)).sort((a, b) => a - b);
    // Marks and inputs must fit together. If they don't, nothing is said about this trial.
    const sound = [...indexes].every((index) => report.marks[report.order ? report.order.indexOf(index) : index] === LETTERS[effects.get(index)!]);
    return sound ? [{ owner, trial, marks }] : [];
  });
}
