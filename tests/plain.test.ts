import assert from "node:assert/strict";
import { test } from "node:test";
import { gradeOf } from "../src/plain.ts";

test("the plain reviewer is graded by what a maintainer would see", () => {
  assert.equal(gradeOf("regression", 3, 1, 2), "right");
  assert.equal(gradeOf("regression", 3, 0, 2), "other");
  assert.equal(gradeOf("regression", 3, 0, 0), "missed");
  assert.equal(gradeOf("clean", 0, 0, 0), "right");
  // A comment that isn't true costs as much time as one that is.
  assert.equal(gradeOf("announced", 1, 0, 0), "alarm");
});
