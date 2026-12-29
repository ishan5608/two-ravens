import assert from "node:assert/strict";
import { test } from "node:test";
import type { TrialReport } from "../src/flock.ts";
import { linksOf } from "../src/links.ts";
import type { Difference, Flight } from "../src/swarm.ts";

const flight = (index: number, type = "TypeError"): Flight => ({ index, origin: "given", x: String(index), old: { kind: "returned", text: "1" }, new: { kind: "raised", type, text: "no" }, places: [0] });
const difference = (trial: number, inputs: number[], type?: string, others: number[] = []): Difference => ({ trial, effect: "breaks", count: inputs.length, inputs, example: flight(inputs[0], type), others: others.map((index) => flight(index, type)) });
const report = (trial: number, marks: string, differences: Difference[], order?: number[]): TrialReport => ({ trial, given: 1, marks, differences, reached: [], ...(order ? { order } : {}) });

test("a kind that went to one finding lights up in every trial", () => {
  const reports = [report(1, ".b.b", [difference(1, [1, 3])]), report(2, "b.b", [difference(2, [0, 4]), difference(2, [9], "KeyError")], [0, 2, 4])];
  // The other kind has no mark that fits it, so trial 2 stays silent about it.
  assert.deepEqual(linksOf(reports, [difference(1, [1, 3])], [[0]], () => 7), [{ owner: 7, trial: 1, marks: [1, 3] }, { owner: 7, trial: 2, marks: [0, 2] }]);
  assert.deepEqual(linksOf(reports, [difference(1, [1, 3])], [[2]], () => 7).map(({ owner }) => owner), [-2, -2]);
  assert.deepEqual(linksOf(reports, [difference(1, [1, 3])], [[0]], () => 0), []);
});
test("in a kind that was split, only the inputs that were looked at are sorted", () => {
  const reports = [report(1, "bbbb", [difference(1, [0, 1, 2, 3])])];
  assert.deepEqual(linksOf(reports, [difference(1, [0, 1, 2, 3], "TypeError", [2])], [[1, 0]], () => 7), [{ owner: -1, trial: 1, marks: [0] }]);
});
test("one trial is sure of its own inputs when another trial's finding was judged small", () => {
  const reports = [report(1, "bb", [difference(1, [0, 1])]), report(2, "b", [difference(2, [0])]), report(3, "b", [difference(3, [0])])];
  assert.deepEqual(linksOf(reports, [difference(1, [0, 1]), difference(2, [0])], [[0], [0]], (trial) => (trial === 1 ? 7 : 0)), [{ owner: 7, trial: 1, marks: [0, 1] }]);
});
test("marks that don't fit their inputs are left alone", () => {
  assert.deepEqual(linksOf([report(1, "b..", [difference(1, [0, 2])])], [difference(1, [0, 2])], [[0]], () => 7), []);
});
