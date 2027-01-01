import assert from "node:assert/strict";
import { test } from "node:test";
import { faultOf, gradeOf } from "../src/plain.ts";

test("the plain reviewer is graded by what a maintainer would see", () => {
  assert.equal(gradeOf("regression", 3, 1, 2), "right");
  assert.equal(gradeOf("regression", 3, 0, 2), "other");
  assert.equal(gradeOf("regression", 3, 0, 0), "missed");
  assert.equal(gradeOf("clean", 0, 0, 0), "right");
  // A comment that isn't true costs as much time as one that is.
  assert.equal(gradeOf("announced", 1, 0, 0), "alarm");
});
test("an example that can't show anything is told why", () => {
  const flight = (kind: "raised" | "returned") => ({ index: 0, origin: "given" as const, x: "1", plain: true, old: kind === "raised" ? { kind, type: "TypeError", text: "no" } : { kind, text: "1" }, new: { kind: "returned" as const, text: "2" }, places: [] });
  assert.equal(faultOf({ problem: "SyntaxError: invalid syntax", flights: [] }), "SyntaxError: invalid syntax");
  assert.match(faultOf({ flights: [flight("raised")] })!, /Every input fails on the old version too: .*TypeError/);
  assert.equal(faultOf({ flights: [flight("raised"), flight("returned")] }), undefined);
  assert.equal(faultOf({ flights: [] }), undefined);
});
