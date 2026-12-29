import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { markdown, type Evidence, type Report } from "../src/report.ts";
// The page is plain JavaScript without a build step, so the browser and this test load the same files.
const load = (name: string) => import(new URL(`../web/${name}.js`, import.meta.url).href) as Promise<any>;
const { isDifferent, layout, markAt, marksOf, ownersFrom, ownersOf, pathOf, searchOf } = await load("marks");
const { callsOf, itemsOf, rowsOf } = await load("values");
const { commentOf, sectionOf } = await load("comment");

const evidence = (more: Partial<Evidence> = {}): Evidence => ({ effect: "breaks", count: 3, x: "(None, 1)", old: "0", new: "raised TypeError: no", script: "from shapes import area\nprint(area(None, 1))", checked: true, also: ["(None, 2)", "`x`\n1"], ...more });
const report = (more: Partial<Report> = {}): Report => ({
  title: "o/r#1", baseSha: "a".repeat(40), headSha: "b".repeat(40), headline: "Changes one thing it doesn't mention.", mood: "bad", minor: [{ id: 9, title: "small", x: "1" }], skipped: 1, unreached: ["a_b.py:3"], note: "One [thing].", models: {},
  promises: [{ id: 1, quote: "Faster *area*", says: "", kind: "changes", verdict: "kept", why: "", evidence: evidence({ effect: "value", count: 2, x: "7" }) }, { id: 2, quote: "No change", says: "", kind: "keeps", verdict: "broken", why: "Something does." }, { id: 3, quote: "Typed", says: "", kind: "untestable", verdict: "not tested", why: "" }],
  surprises: [{ id: 1, title: "area(None) | raises", matters: "high", input: "valid", why: "Who passes None.", wording: "unchecked", evidence: evidence() }, { id: 4, title: "Two", matters: "low", input: "odd", why: "", wording: "supported", decision: "Intended: two", evidence: evidence({ checked: false, also: [], x: "a`b" }) }],
  counts: { inputs: 1234, changed: 5, trials: 2, differences: 2, confirmed: 2 }, ...more,
});

test("the comment on the page is the comment that gets posted", () => {
  for (const ids of [[1], [4], [1, 4], []]) assert.equal(commentOf(report(), ids), markdown(report(), { surprises: ids }));
  const plain = report({ promises: [], unreached: [], skipped: 0, note: undefined });
  assert.equal(commentOf(plain, [1]), markdown(plain, { surprises: [1] }));
});

test("only the part a person rewrote changes in the comment", () => {
  const own = sectionOf(report().surprises[0]);
  assert.equal(commentOf(report(), [1, 4], new Map([[1, "My words"]])), commentOf(report(), [1, 4]).replace(own, "My words"));
  assert.equal(commentOf(report(), [1], new Map([[1, "  "]])), commentOf(report(), [1]));
});

const trials = () => new Map<number, { name: string; marks: string; code: string }>([[1, { name: "promise 1: speed", marks: "..vv", code: "" }], [2, { name: "odd values: None", marks: ".b.bbm", code: "" }], [3, { name: "closer look: more", marks: "bv", code: "" }]]);
const settled = [{ id: 1, trial: 2, effect: "breaks", count: 3, x: "(None, 1)" }, { id: 2, trial: 1, effect: "value", count: 2, x: "7" }];
test("a mark belongs to a finding only when that is certain", () => {
  const marks = (list = settled, all = trials()) => marksOf(all, ownersOf(report(), list, all));
  const sorted = marks();
  assert.deepEqual([sorted.letters.join(""), sorted.owner], [".b.bbmbv..vv", [0, 1, 0, 1, 1, 0, 0, 0, 0, 0, -1, -1]]);
  assert.deepEqual(sorted.groups.filter(({ n }: { n: number }) => n > 0).map(({ name, n }: { name: string; n: number }) => [name, n]), [["odd values", 6], ["a closer look", 2], ["the promises", 4]]);
  assert.deepEqual(marksOf(trials(), ownersFrom([{ owner: 1, trial: 2, marks: [1, 3] }, { owner: -1, trial: 3, marks: [1] }])).owner, [0, 1, 0, 1, 0, 0, 0, -1, 0, 0, 0, 0]);
  // One more of the same kind in that trial, and nobody can say which three are meant.
  const more = trials();
  more.get(2)!.marks += "b";
  assert.ok(marks(settled, more).owner.every((owner: number) => owner <= 0));
  // Another example, or two that look the same: not certain either.
  assert.ok(marks([{ ...settled[0], x: "(None, 2)" }]).owner.every((owner: number) => owner <= 0));
  assert.ok(marks([...settled, { ...settled[0], id: 3, trial: 3 }]).owner.every((owner: number) => owner <= 0));
  assert.deepEqual(["odd values: a", "promise 12: b", "closer look: c", "unknown"].map(searchOf), [0, 7, 6, 6]);
  assert.deepEqual([".", "m", "r", "b", "w"].map(isDifferent), [false, false, false, true, true]);
});
test("ten thousand marks fit into every width, and each is found under the pointer", () => {
  const many = new Map([..."abcdefgh"].map((_, i) => [i, { name: ["odd values", "removed lines", "sizes and limits", "state and copies", "combinations", "text in pieces", "closer look", "promise 1"][i] + ": x", marks: ".v".repeat(625 + i * 5), code: "" }]));
  const marks = marksOf(many);
  for (const width of [358, 700, 973, 1360]) {
    for (const live of [false, true]) {
      const place = layout(marks, width, { live });
      assert.ok(Math.max(...place.X) + place.cell <= width, `${width} ${live}`);
      assert.ok(Math.max(...place.Y) < place.height, `${width} ${live}`);
      for (const i of [0, 777, marks.n - 1]) assert.equal(markAt(place, place.X[i] + 1, place.Y[i]), i);
      assert.equal(pathOf(marks, place, true, (i: number) => marks.letters[i] === "v").split("M").length - 1, marks.n / 2);
    }
  }
  assert.equal(layout(marksOf(new Map()), 1360).height, 0);
});
test("takes printed results apart at their own commas", () => {
  assert.deepEqual(itemsOf("('a, b', [1, (2, 3)], {'k': 1})").items.map(({ text }: { text: string }) => text), ["'a, b'", "[1, (2, 3)]", "{'k': 1}"]);
  assert.deepEqual(itemsOf("{'a': [1, 2], 'it\\'s': ':'}").items, [{ key: "'a'", text: "[1, 2]" }, { key: "'it\\'s'", text: "':'" }]);
  for (const cutOff of ["(1, 2", "('a, 1)", "(1) + (2)", "plain", "[1, 2…"]) assert.equal(itemsOf(cutOff), undefined, cutOff);
  const script = "x = 1\nprint((list(a), list(b)))";
  assert.deepEqual(rowsOf("([0], [1])", "([0], [])", script), [[{ label: "list(a)", text: "[0]", changed: false }, { label: "list(b)", text: "[1]", changed: true }], [{ label: "list(a)", text: "[0]", changed: false }, { label: "list(b)", text: "[]", changed: true }]]);
  assert.deepEqual(rowsOf("(2, [5])", "(1, [5])", "def run(x):\n    calls, a = x\n    return calls, list(a)")[0].map(({ label }: { label: string }) => label), ["calls", "list(a)"]);
  assert.deepEqual(rowsOf("([0], [1])", "raised TypeError: no", script)[1], [{ label: "raises", text: "TypeError: no", changed: true }]);
  assert.deepEqual(callsOf("import a\nx = 1\nprint(a.b(x))"), ["x = 1", "a.b(x)"]);
  assert.deepEqual(callsOf("import a\ndef run(x):\n    p, q = a.split(x)\n    return list(p), list(q)\n\nprint(run((None, 1)))"), ["x = (None, 1)", "p, q = a.split(x)"]);
  assert.deepEqual(callsOf("def run(x):\n    if x:\n        return 1\n    return 2\nprint(run(3))"), ["run(3)"]);
});
test("the page has every place that its script looks for", () => {
  const page = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  const code = readFileSync(new URL("../web/app.js", import.meta.url), "utf8");
  for (const [, id] of code.matchAll(/\$\("([\w-]+)"\)/g)) assert.ok(page.includes(`id="${id}"`) || code.includes(`id: "${id}"`), id);
});
