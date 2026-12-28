import assert from "node:assert/strict";
import { test } from "node:test";
import type { Review } from "../src/review.ts";
import { scoreOf, type BlindCase } from "../src/score.ts";

const review = (verdicts: string[], findings: [number, string][] = [], reached = [0], finished = true) =>
  ({ receipts: verdicts.map((verdict, i) => ({ verdict, reached, probe: `p${i + 1}` })), findings: findings.map(([probe, announced]) => ({ probe, announced, title: "t" })), finished }) as unknown as Review;
const score = (kind: BlindCase["kind"], result: Review, known = "p1") => scoreOf({ kind } as BlindCase, result, async (probe) => probe === known);

test("a regression must be the known one, and reported as a surprise", async () => {
  assert.equal(await score("regression", review(["changed"], [[1, "no"]])), "right");
  assert.equal(await score("regression", review(["changed"], [[1, "yes"]])), "downplayed");
  assert.equal(await score("regression", review(["changed"], [[1, "no"]]), "p9"), "other");
  assert.equal(await score("regression", review(["changed"])), "other");
  assert.equal(await score("regression", review(["same"])), "missed");
});
test("finding nothing in a clean change counts only if the change was run", async () => {
  assert.equal(await score("clean", review(["same"])), "right");
  assert.equal(await score("clean", review(["same"], [], [])), "unchecked");
  assert.equal(await score("clean", review(["changed"], [[1, "no"]])), "alarm");
});
test("an announced change must be found and recognised as announced", async () => {
  assert.equal(await score("announced", review(["changed"], [[1, "yes"]])), "right");
  assert.equal(await score("announced", review(["changed"], [[1, "no"]])), "other");
  assert.equal(await score("announced", review(["same"])), "missed");
});
test("an unfinished review is never right", async () => assert.equal(await score("clean", review(["same"], [], [0], false)), "unfinished"));
