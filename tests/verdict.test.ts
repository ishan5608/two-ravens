import assert from "node:assert/strict";
import { test } from "node:test";
import { judge, type Outcome } from "../src/verdict.ts";

const value = (text: string): Outcome => ({ kind: "returned", text });
const error = (kind: "raised" | "load-error"): Outcome => ({ kind, type: "TypeError", text: "no" });

test("a stable difference is a change", () => {
  assert.equal(judge([value("1"), value("1")], [error("raised"), error("raised")]), "changed");
  assert.equal(judge([value("1"), value("1")], [error("load-error"), error("load-error")]), "changed");
});
test("equal results are the same", () => assert.equal(judge([value("1"), value("1")], [value("1"), value("1")]), "same"));
test("a flaky side never becomes a finding", () => {
  assert.equal(judge([value("1"), value("2")], [value("3"), value("3")]), "unstable");
  assert.equal(judge([value("1"), value("1")], [value("3"), value("4")]), "unstable");
});
test("a probe that can't load on the old code proves nothing", () =>
  assert.equal(judge([error("load-error"), error("load-error")], [value("1"), value("1")]), "invalid-probe"));
test("one run is not enough", () => assert.throws(() => judge([value("1")], [value("2")])));
