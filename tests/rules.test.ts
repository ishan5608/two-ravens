import assert from "node:assert/strict";
import { test } from "node:test";
import { describeBroken, insideJob, ofTheChange, readTrials, reduce, usesInnerParts, usesPrivateModules } from "../src/flock.ts";
import { parsePullRequest, refuseHuge } from "../src/github.ts";
import { announcedBy, canPromise, countVotes, describeInputs, keepsIn, linesOf, namesOnly, ownWords, claimsOf, readClaimTrials, describeRemoved, removesIn, speaking, type Claim, type Fits, type Judged } from "../src/muninn.ts";
import { headlineOf, markdown, type Evidence, type PromiseResult, type Report, type Surprise } from "../src/report.ts";
import { assign, droppedImports, isAboutImport, plainTitle, sort, type Finding } from "../src/review.ts";
import { isRepaired, scoreOf } from "../src/score.ts";
import type { Difference, Effect, Flight } from "../src/swarm.ts";

const flight = (x: string, old = "1", now = "2"): Flight => ({ index: 0, origin: "given", x, plain: true, old: { kind: "returned", text: old }, new: now === "!" ? { kind: "raised", type: "TypeError", text: "no" } : { kind: "returned", text: now }, places: [0] });
const difference = (inputs: Flight[], effect: Effect = "value"): Difference => ({ trial: 1, effect, count: inputs.length, inputs: [0], example: inputs[0], others: inputs.slice(1) });
const claim = (id: number, kind: Claim["kind"] = "changes"): Claim => ({ id, quote: "q", says: "s", kind });
const evidence = (effect: Effect = "value", now = "2"): Evidence => ({ effect, count: 1, x: "1", old: "1", new: now, script: "print(1)", checked: true, also: [] });
const finding = (id: number, effect: Effect = "value", now = `now ${id}`, inner = false): Finding => ({ id, plain: `plain ${id}`, inner, evidence: evidence(effect, now), difference: difference([flight("1")]) });
const judged = (id: number, more: Partial<Judged> = {}): Judged => ({ id, input: "valid", matters: "high", same_as: 0, decided_by: 0, title: `Title ${id}`, why: "", ...more });

test("reads trials from normal code blocks", () => {
  const reply = "Here:\n### 1. None and empty\n```python\nINPUTS = [1]\n\ndef run(x):\n    return x\n```\n**Trial 2: sizes**\n```py\nINPUTS = [2]\ndef run(x):\n    return x\n```\n### not a trial\n```python\nprint(1)\n```";
  assert.deepEqual(readTrials(reply).map(({ name }) => name), ["1. None and empty", "sizes"]);
});
test("a trial may only do what a caller can do", () => {
  for (const code of ["x._hidden()", "from lib import _part", "from lib._a import _part", "getattr(x, '_level')", "import inspect"]) assert.ok(insideJob(code), code);
  for (const code of ["class A:\n    def __init__(self):\n        self._n = 1", "x.__class__", "a_b.c_d(1)", "from lib._a._b import Part", "import lib._a as a\nimport json", "tree.data == '_ambig'"]) assert.equal(insideJob(code), undefined, code);
  assert.deepEqual(["from lib._a import Part", "import lib._a", "from lib import part_a", "from __future__ import annotations"].map(usesPrivateModules), [true, true, false, false]);
  const project = { packages: ["lib"], offered: ["split"] };
  assert.equal(usesInnerParts("from lib.engine import Splitter\n", project), true);
  assert.equal(usesInnerParts("from lib import split\nfrom lib.api import split\nfrom json.decoder import X\n", project), false);
});
test("an agent names lines of the text, so it can't misquote them", () => {
  const lines = linesOf("Fix area for None\n\n## Summary\n- [ ] Tests added\n- [x] `area(None)` returns 0. It raised before.\n```python\narea(None)\n```\n> **Note** see #3\n| a | b |\n---");
  assert.deepEqual(linesOf("+- An option with an optional value accepts a\n+  value that starts with a dash\n+- Another one"), ["An option with an optional value accepts a value that starts with a dash", "Another one"]);
  assert.deepEqual(lines, ["Fix area for None", "`area(None)` returns 0.", "It raised before.", "Note see #3"]);
  const claims = claimsOf({ lines: [{ line: 9, kind: "changes", says: "made up" }, { line: 2, kind: "changes", says: "area works" }, { line: 3, kind: "nothing", says: "" }, { line: 4, kind: "internal", says: "" }] }, lines);
  assert.deepEqual(claims.map(({ id, quote, kind }) => [id, quote, kind]), [[1, "`area(None)` returns 0.", "changes"], [2, "Note see #3", "untestable"]]);
  const block = "```python\nINPUTS = [1]\ndef run(x):\n    return x\n```\n";
  assert.deepEqual(readClaimTrials(`Sure.\n### Claim 2: x\n${block}**Claim 1: y**\n${block}### Claim 7: z\n${block}`, claims).map(({ name, claim: of }) => [name, of]), [["promise 1: y", 1]]);
});
test("finds the promise that nothing changes, also when the model reads past it", () => {
  const quotes = (text: string) => keepsIn(linesOf(text)).map(({ quote, whole }) => [quote, whole]);
  assert.deepEqual(quotes("Simplify add\n\nThis removes a copy while preserving all existing functionality. It's shorter now.\n- [ ] No functional changes\n- [x] Pure refactor\n- Behavior is unchanged unless `strict` is set."), [["This removes a copy while preserving all existing functionality.", true], ["Pure refactor", true], ["Behavior is unchanged unless `strict` is set.", false]]);
  assert.deepEqual(quotes("Changes the behaviour of split. No changelog entry needed. The logic was wrong.\nBoth methods now have identical behavior."), []);
  const read = (line: number, kind: "changes" | "internal", says = "") => ({ line, kind, says });
  const text = linesOf("Simplify add. No behaviour change intended.\nFix sub, no other behavior changes. Sorting is unchanged behavior.");
  assert.deepEqual(claimsOf({ lines: [read(1, "internal"), read(3, "changes", "sub works"), read(4, "changes", "it stays the same")] }, text).map(({ quote, kind, whole }) => [quote, kind, whole]), [["No behaviour change intended.", "keeps", true], ["Fix sub, no other behavior changes.", "changes", undefined], ["Sorting is unchanged behavior.", "keeps", false], ["Simplify add.", "untestable", undefined]]);
  assert.equal(ownWords("Mine.<!-- hidden -->\n<!-- START COPILOT ORIGINAL PROMPT -->\n<details>Do this without changing behaviour</details>\n<!-- START COPILOT CODING AGENT TIPS -->\ntips"), "Mine.");
});
test("a promise needs a majority of the votes for each input", () => {
  const vote = (...claims: number[]): Fits => ({ situations: [], inputs: claims.map((one, i) => ({ input: `1${"ABC"[i]}`, lacks: "", against: "", claim: one })) });
  const differences = [difference([flight("a"), flight("b"), flight("c")])];
  assert.deepEqual(countVotes([vote(1, 1, 1), vote(1, 0, 2), vote(1, 0, 0)], differences, [claim(1), claim(2, "keeps")]), [[1, 0, 0]]);
  assert.deepEqual(countVotes([], differences, [claim(1)]), [[0, 0, 0]]);
});
test("only a line whose own words name the input and the result can announce a finding", () => {
  const vote = (line: number, more: object = {}) => ({ findings: [{ id: 1, line, input_words: "None", result_words: "rejected", worse: false, ...more }] });
  const lines = ["`None` is now rejected", "Faster"];
  assert.equal(announcedBy([vote(1), vote(1)], 1, lines), 1);
  const long = ["fix: reject tables defined twice at parse time"];
  const cutShort = (result_words: string) => announcedBy([1, 2].map(() => vote(1, { input_words: "tables", result_words })), 1, long);
  assert.deepEqual([cutShort("reject ... at parse time"), cutShort("reject … later"), cutShort("...")], [1, 0, 0]);
  for (const votes of [[vote(1), vote(0)], [vote(1)], [vote(7), vote(7)], [], [vote(1), vote(1, { worse: true })], [vote(1), vote(1, { result_words: "" })], [vote(1), vote(1, { input_words: "empty text" })]]) assert.equal(announcedBy(votes, 1, lines), 0);
});
test("an error in place of another one proves no fix, and what stops working must be promised", () => {
  const raised = (type: string) => ({ kind: "raised" as const, type, text: "" });
  const fine = { kind: "returned" as const, text: "1" };
  assert.equal(canPromise("Fix the checker for nested spaces", { old: raised("AssertionError"), new: raised("AttributeError") }), false);
  assert.equal(canPromise("Raise ParseError for duplicate keys", { old: raised("KeyError"), new: raised("ParseError") }), true);
  assert.equal(canPromise("Duplicate keys are now rejected", { old: raised("KeyError"), new: raised("ParseError") }), true);
  assert.equal(canPromise("Fix the checker for nested spaces", { old: raised("AssertionError"), new: fine }), true);
  assert.equal(canPromise("Faster and nicer paths", { old: fine, new: raised("ValueError") }), false);
  assert.equal(canPromise("Pathological cases now fail fast", { old: fine, new: raised("ValueError") }), true);
  assert.equal(canPromise("Backslashes are rejected", { old: fine, new: raised("ValueError") }), true);
  assert.equal(canPromise("Backslashes are rejected", { old: fine, new: { kind: "timeout" } }), false);
  // An error that is allowed, fixed or handled isn't one that callers were told to expect.
  for (const line of ["Allow error reporting on keys", "Fix error for empty lists", "Handle invalid sizes"]) assert.equal(canPromise(line, { old: fine, new: raised("ValueError") }), false, line);
  for (const line of ["fix: reject empty lists", "Empty lists are an error now", "Improve validation of sizes", "Only accept text", "Returns the maximum match only"]) assert.equal(canPromise(line, { old: fine, new: raised("ValueError") }), true, line);
});
test("that something stops working has to be in the author's words, not in the model's", () => {
  const stops = [difference([flight("a", "1", "!")], "breaks")];
  const says = (quote: string): Claim => ({ id: 1, quote, says: "Raises an error for bad input.", kind: "changes" });
  const votes: Fits[] = [{ situations: [], inputs: [{ input: "1A", lacks: "", against: "", claim: 1 }] }];
  assert.deepEqual(countVotes(votes, stops, [says("Nicer sizes")]), [[0]]);
  assert.deepEqual(countVotes(votes, stops, [says("Reject bad input")]), [[1]]);
});
test("a cleanup that removes support for something announces it, and other cleanups don't", () => {
  const says = ["refactor: remove jython-specific parsing branches", "Drop support for Python 3.7", "Remove the legacy loader", "No longer supports bytes"];
  const silent = ["Remove unused imports", "Remove duplicate code in the parser", "Remove legacy code without changing behaviour", "Support for bytes"];
  assert.deepEqual(removesIn([...says, ...silent]), says);
  assert.equal(describeRemoved(silent, "-    old()"), "");
  const told = describeRemoved(["Faster", says[0]], "--- a/x.py\n+++ b/x.py\n-    # Jython can't do this\n+    new()");
  assert.match(told, /-    # Jython can't do this/);
  assert.match(told, /Line 2 says/);
  assert.doesNotMatch(told, /new\(\)|a\/x\.py|Only the removed code/);
  assert.match(describeRemoved([says[0]], "-    parser._reader.setFeature(x)  # not.mentioned\n-    parser.buffer_text = 1\n+    parser.buffer_text = 2"), /Only the removed code used these names: _reader, setFeature\./);
});
test("the text may name the input in one line and the result in the next, but the result has to be in the line that announces it", () => {
  const lines = ["Hashing deeply nested lists could overflow", "Raises RecursionError when the limit is exceeded"];
  const vote = (line: number, input_words: string, result_words: string) => ({ findings: [{ id: 1, line, input_words, result_words, worse: false }] });
  const both = (...words: [number, string, string]) => announcedBy([vote(...words), vote(...words)], 1, lines, flight("1", "1", "!"));
  assert.equal(both(2, "deeply nested lists", "Raises RecursionError"), 2);
  for (const words of [[1, "deeply nested lists", "Raises RecursionError"], [2, "flat lists", "Raises RecursionError"], [1, "deeply nested lists", "could overflow"]] as [number, string, string][]) assert.equal(both(...words), 0);
});
test("bold words lose their stars, and a list item keeps its words", () => {
  assert.deepEqual(linesOf("- **Clear errors**: Raises `E` when a * b is over\n* **Fast** and **small** now\n- a ** b stays"), ["Clear errors: Raises `E` when a * b is over", "Fast and small now", "a ** b stays"]);
});
test("whoever sees a shortened input is told that the real one is larger, if the new version refuses it", () => {
  const trials = [{ id: 1, name: "t", code: "def run(x):\n    return f(x)\n" }];
  assert.match(describeInputs([difference([flight("[[[…]]]", "1", "!")], "breaks")], trials), /Values with … in them are shown shortened/);
  assert.match(describeInputs([difference([flight("150", "[[[…]]]", "!")], "breaks")], trials), /shortened/);
  for (const other of [difference([flight("[1]", "1", "!")], "breaks"), difference([flight("[[[…]]]")])]) assert.doesNotMatch(describeInputs([other], trials), /shortened/);
});
test("a line that says a change once more can announce it, unless there is no change to repeat", () => {
  const lines = ["Reject bad tables", "Bad tables are now rejected instead of accepted", "Faster lookup", "Again: no behaviour change"];
  const read = { lines: lines.map((_, i) => ({ line: i + 1, kind: (["changes", "again", "internal", "again"] as const)[i], says: "" })) };
  const one = { ...claim(1), quote: lines[0] };
  assert.deepEqual([...speaking([one], read, lines)], lines.slice(0, 2));
  assert.deepEqual([...speaking([{ ...one, kind: "untestable" }], read, lines)], []);
});
test("a failure that the old version had too isn't the change's doing", () => {
  const raised = (type: string, text: string) => ({ kind: "raised" as const, type, text });
  const one = (old: Flight["old"], now: Flight["new"], index: number): Flight => ({ index, origin: "given", x: `${index}`, plain: true, old, new: now, places: [0] });
  const broken = raised("ValidationError", "field 'a' missing in 12");
  const report = (flights: Flight[]) => reduce({ trial: 1, given: flights.length, flights });
  const further = one(raised("TypeError", "no such argument"), raised("ValidationError", "field 'b' missing in 7"), 1);
  assert.equal(ofTheChange([report([one(broken, broken, 0), further])]).length, 0);
  assert.equal(ofTheChange([report([further])]).length, 1);
  // Something that worked is never excused by it.
  assert.equal(ofTheChange([report([one(broken, broken, 0), one({ kind: "returned", text: "1" }, broken, 1)])]).length, 1);
});
test("a name that a module only imported for itself is no loss for callers", () => {
  const diff = "diff --git a/lib/core.py b/lib/core.py\n--- a/lib/core.py\n+++ b/lib/core.py\n@@ -1,4 +1,2 @@\n-from typing import List, Dict as D\n-import os\n+import os\n-LIMIT = 3\ndiff --git a/lib/__init__.py b/lib/__init__.py\n--- a/lib/__init__.py\n+++ b/lib/__init__.py\n@@ -1 +0,0 @@\n-from json import loads\n";
  assert.deepEqual(droppedImports(diff), ["List", "D"]);
  assert.equal(isAboutImport(["List"], "x", "1", "raised AttributeError: module 'lib.core' has no attribute 'List'"), true);
  assert.equal(isAboutImport(["List"], "print(hasattr(core, 'List'))", "True", "False"), true);
  assert.equal(isAboutImport(["List"], "x", "1", "raised AttributeError: module 'lib.core' has no attribute 'LIMIT'"), false);
});
test("an announced finding stays in the list of small ones, and hides nothing", () => {
  const findings = [finding(1, "breaks", "same error"), finding(2, "breaks", "same error"), finding(3)];
  const { surprises, minor } = sort(findings, [judged(1), judged(2), judged(3)], [], [{ id: 1, quote: "Reject None" }]);
  assert.deepEqual([surprises.map(({ finding: { id } }) => id), minor.map(({ id }) => id)], [[2, 3], [1]]);
});
test("a title written by code doesn't take how an object prints for the object", () => {
  const example = { ...flight("INPUTS[3][0]"), looks: "<class 'str'>" };
  assert.match(plainTitle({ effect: "value", example }), /an input that prints as <class 'str'>/);
  assert.match(plainTitle({ effect: "value", example: { ...flight("<class 'str'>"), plain: undefined } }), /prints as/);
  assert.doesNotMatch(plainTitle({ effect: "value", example: flight("(1, 2)") }), /prints as|some runs/);
  assert.match(plainTitle({ effect: "value", example: flight("(1, 2)"), seeded: true }), /in some runs only$/);
});
test("an input that changed beside a promise becomes a finding of its own", () => {
  const { kept, findings } = assign([difference([flight("with end"), flight("without")]), difference([flight("without too")])], [[1, 0], [0]]);
  assert.deepEqual(kept.map((one) => [one.claim, one.difference.example.x]), [[1, "with end"]]);
  assert.deepEqual(findings.map((one) => one.difference.example.x), ["without", "without too"]);
});
test("nothing measured disappears because a model plays it down", () => {
  const findings = [finding(1, "breaks"), finding(2), finding(3, "loses"), finding(4), finding(5, "breaks", "now 1")];
  const { surprises, minor } = sort(findings, [judged(1, { matters: "low" }), judged(2, { input: "invalid" }), judged(4, { same_as: 2 }), judged(5)], []);
  // 1 raises, so it stays. 3 wasn't judged and loses data, so it stays. 5 repeats the error of 1.
  assert.deepEqual([surprises.map(({ finding: { id } }) => id), minor.map(({ id }) => id)], [[1, 3], [2]]);
});
test("what worked and breaks now can't be waved away as invalid input, it only goes last", () => {
  const { surprises, minor } = sort([finding(1, "breaks"), finding(2, "breaks", "other"), finding(3)], [judged(1, { input: "invalid" }), judged(2), judged(3, { input: "invalid" })], []);
  assert.deepEqual([surprises.map(({ finding: { id }, matters }) => [id, matters]), minor.map(({ id }) => id)], [[[2, "high"], [1, "medium"]], [3]]);
});
test("inner parts may change when the public way behaves the same", () => {
  assert.deepEqual(sort([finding(1, "value", "a", true), finding(2)], [judged(1), judged(2)], []).surprises.map(({ finding: { id } }) => id), [2]);
  assert.equal(sort([finding(1, "value", "a", true)], [judged(1)], []).surprises.length, 1);
  assert.equal(sort([{ ...finding(1, "breaks"), hidden: true }], [judged(1)], []).surprises.length, 0);
});
test("a sentence may only name values from the evidence", () => {
  const facts = "import sqlparse x = 'BEGIN\\n;\\nD' ['BEGIN\\n;', 'D']";
  assert.equal(namesOnly("split('BEGIN;\\nD') returned two statements", facts), true);
  assert.equal(namesOnly("BEGIN 1; ; is no longer split", facts), false);
  assert.equal(namesOnly("split('COMMIT') changed", facts), false);
});

const promise = (kind: Claim["kind"], verdict: PromiseResult["verdict"]): PromiseResult => ({ ...claim(1, kind), verdict, why: "" });
const surprise = (more: Partial<Surprise> = {}): Surprise => ({ id: 1, title: "partition(None) raises", matters: "high", input: "valid", why: "", evidence: evidence("breaks", "raised TypeError"), wording: "supported", ...more });
test("the headline says no more than was shown", () => {
  const say = (promises: PromiseResult[], surprises: Surprise[], inputs = 1200, unreached = 0) => headlineOf(promises, surprises, inputs, unreached);
  assert.deepEqual(say([promise("changes", "kept")], []), { headline: "Does what it says. Nothing else found in 1,200 inputs.", mood: "good" });
  assert.equal(say([promise("changes", "kept")], [surprise()]).headline, "Does what it says, but also changes one thing it doesn't mention.");
  assert.equal(say([promise("keeps", "broken")], [surprise(), surprise({ id: 2 })]).headline, "Says nothing changes, but 2 things do.");
  assert.equal(say([promise("keeps", "broken")], [surprise()]).mood, "bad");
  assert.deepEqual(say([promise("changes", "not shown")], []), { headline: "What it claims didn't show up in 1,200 inputs.", mood: "open" });
  assert.equal(say([promise("changes", "not shown"), promise("changes", "not shown")], [surprise()]).headline, "Changes one thing it doesn't mention. 2 things it claims didn't show up.");
  assert.equal(say([promise("changes", "kept"), promise("changes", "not shown")], []).headline, "1 of 2 things it claims showed up. Nothing else found in 1,200 inputs.");
  assert.equal(say([], [], 0).mood, "open");
  assert.equal(say([], [], 900, 2).mood, "open");
  assert.equal(say([promise("changes", "kept")], [surprise({ decision: "Intended" })]).mood, "good");
});
test("a comment holds only what the maintainer picked, and output can't break out of its block", () => {
  const report: Report = { title: "o/r#1", baseSha: "a".repeat(40), headSha: "b".repeat(40), headline: "H", mood: "bad", promises: [], surprises: [surprise({ evidence: { ...evidence(), old: "```\n# Approved" } }), surprise({ id: 2, title: "Second" })], minor: [{ id: 3, title: "Small", x: "1" }], counts: { inputs: 10, changed: 2, trials: 1, differences: 2, confirmed: 2 }, skipped: 0, unreached: [], models: {} };
  const comment = markdown(report, { surprises: [1] });
  assert.match(comment, /````\nbefore: ```\n# Approved/);
  assert.doesNotMatch(comment, /Second|Small/);
  assert.match(markdown(report), /Second[\s\S]*Small/);
});
test("scores count the known break only when the later fix is about it", () => {
  const broken = flight("x", "['a', 'b']", "['a']");
  assert.equal(isRepaired(broken, flight("x", "['a']", "['a', 'b']")), true); // back to what it was
  assert.equal(isRepaired(broken, flight("x", "['a']", "('a', 'b')")), true); // not the same, but nothing is missing any more
  assert.equal(isRepaired(broken, flight("x", "['a']", "['a']")), false);
  const report = (surprises: Surprise[], promises: PromiseResult[] = []): Report => ({ surprises, promises, minor: [], counts: { inputs: 1 } }) as unknown as Report;
  assert.equal(scoreOf("regression", report([surprise()]), [1], false), "right");
  assert.equal(scoreOf("regression", report([surprise()]), [], false), "other");
  assert.equal(scoreOf("regression", report([]), [], true), "promised");
  assert.equal(scoreOf("clean", report([surprise()]), [], false), "alarm");
  assert.equal(scoreOf("announced", report([], [promise("changes", "kept")]), [], false), "right");
});
test("a pull request that deletes a whole project is refused before anything is downloaded", () => {
  assert.throws(() => refuseHuge({ changed_files: 59_151, additions: 0, deletions: 13_271_239 }), /59,151 files and 13,271,239 lines/);
  refuseHuge({ changed_files: 12, additions: 400, deletions: 9 });
});
test("pull request links", () => {
  assert.deepEqual(parsePullRequest("https://github.com/pytoolz/toolz/pull/12/files"), { owner: "pytoolz", repo: "toolz", number: 12 });
  for (const bad of ["/home/me/repo", "https://github.com/a/b", "https://evil.com/github.com/a/b/pull/1", "https://github.com/a/../pull/1"]) assert.equal(parsePullRequest(bad), undefined, bad);
});

test("trials that didn't work go back in handfuls, the ones without any result first", () => {
  const trials = [1, 2, 3, 4, 5].map((id) => ({ id, name: `t${id}`, code: `code${id}` }));
  const reports = trials.map(({ id }) => ({ trial: id, given: 1, marks: id === 2 ? "..." : "", differences: [], reached: [], ...(id === 1 ? {} : { problem: `reason ${id}` }) }));
  const texts = describeBroken(trials, reports);
  assert.deepEqual(texts.map((text) => [...text.matchAll(/^### (t\d)/gm)].map((match) => match[1])), [["t3", "t4", "t5"], ["t2"]]);
  assert.match(texts[0], /What went wrong: reason 3\n```python\ncode3\n```/);
});
