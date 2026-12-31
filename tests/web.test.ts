import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { markdown, type Evidence, type Report } from "../src/report.ts";
// The page is plain JavaScript without a build step, so the browser and this test load the same files.
const load = (name: string) => import(new URL(`../web/${name}.js`, import.meta.url).href) as Promise<any>;
const { isDifferent, layout, markAt, marksOf, ownersFrom, ownersOf, pathOf, searchOf } = await load("marks");
const { callsOf, itemsOf, partsOf, rowsOf } = await load("values");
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
      // The lens draws only what lies under it, and always the mark in its middle.
      const [x, y] = [place.X[777], place.Y[777]];
      const drawn = pathOf(marks, place, false, () => true, { left: x - 20, right: x + 20, top: y - 15, bottom: y + 15 }).split("M").length - 1;
      assert.ok(drawn > 5 && drawn < 90, `${drawn} marks under the lens`);
      assert.equal(pathOf(marks, place, true, (i: number) => i === 777, { left: x, right: x, top: y - 1, bottom: y + 1 }).split("M").length - 1, 1);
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
  assert.deepEqual(callsOf("# Only shows in some runs\nimport a\nx = 1\nprint(a.b(x))"), ["x = 1", "a.b(x)"]);
  assert.deepEqual(callsOf("import a\ndef run(x):\n    p, q = a.split(x)\n    return list(p), list(q)\n\nprint(run((None, 1)))"), ["x = (None, 1)", "p, q = a.split(x)"]);
  assert.deepEqual(callsOf("def run(x):\n    if x:\n        return 1\n    return 2\nprint(run(3))"), ["run(3)"]);
});
test("shows which part of a value is different", () => {
  assert.deepEqual(partsOf("[0, 0]", "[0]"), { before: "[0", middle: ", 0", after: "]", cut: false });
  assert.deepEqual(partsOf("[0]", "[0, 0]"), { before: "[0", middle: "", after: "]", cut: false });
  assert.deepEqual(partsOf("True", "False"), { before: "", middle: "", after: "True", cut: false });
  assert.deepEqual(partsOf("same", "same"), { before: "", middle: "", after: "same", cut: false });
  assert.deepEqual(partsOf("alone", undefined), { before: "", middle: "", after: "alone", cut: false });
  // A long value is cut around the difference, and nothing is left out when all of it is asked for.
  const [old, now] = [`${"a".repeat(400)}1${"b".repeat(400)}`, `${"a".repeat(400)}2${"b".repeat(400)}`];
  const short = partsOf(old, now);
  assert.deepEqual([short.before.at(0), short.middle, short.after.at(-1), short.cut], ["…", "1", "…", true]);
  assert.ok(`${short.before}${short.middle}${short.after}`.length < 210);
  const whole = partsOf(old, now, true);
  assert.equal(whole.before + whole.middle + whole.after, old);
});
test("the page has every place that its script looks for", () => {
  const page = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  const code = readFileSync(new URL("../web/app.js", import.meta.url), "utf8");
  for (const [, id] of code.matchAll(/\$\("([\w-]+)"\)/g)) assert.ok(page.includes(`id="${id}"`) || code.includes(`id: "${id}"`) || code.includes(`id="${id}"`), id);
});

const { linesOfDiff, piecesOf, piecesOfLines, withPieces } = await load("code");
const { handleFor } = await load("scroll");
const { blocksOf, partsOf: markdownParts } = await load("markdown");
test("colours in code leave every letter where it is", () => {
  const code = "from shapes import area  # it's here\n\nINPUTS = [(None, 1.5), 'it\\'s', \"\"\"two\nlines\"\"\", rb'x']\n\n@wraps\ndef run(x, *, _is=3):\n    return f\"{x!r}\" if not x else area(*x)\n'open";
  const pieces: { kind: string; text: string }[] = piecesOf(code);
  assert.equal(pieces.map(({ text }) => text).join(""), code);
  const all = (kind: string) => pieces.filter((one) => one.kind === kind).map(({ text }) => text);
  assert.deepEqual(all("text"), ["'it\\'s'", '"""two\nlines"""', "rb'x'", 'f"{x!r}"', "'open"]);
  assert.deepEqual([all("note"), all("number"), all("name")], [["# it's here"], ["1", "1.5", "3"].slice(1), ["run"]]);
  assert.deepEqual(all("word"), ["from", "import", "None", "def", "return", "if", "not", "else"]);
});
test("a docstring stays text on every line, also when it starts above the part that is shown", () => {
  const kinds = (lines: string[]) => piecesOfLines(lines).map((line: { kind: string; text: string }[]) => line.filter(({ text }) => text.trim()).map(({ kind }) => kind || "-").join(" "));
  const q = '"""';
  assert.deepEqual(kinds(["def f():", `    ${q}`, "    Headers and data from it.", "", `    ${q}`, "    return 1"]), ["word name -", "text", "text", "", "text", "word number"]);
  assert.deepEqual(kinds(["    Headers and data from it.", `    ${q}`, "    return 1"]), ["text", "text", "word number"]);
  assert.deepEqual(kinds([`X = ${q}`, "a and b", q, "import x"]), ["- text", "text", "text", "word -"]);
  assert.deepEqual(kinds([`    ${q}One line and done.${q}`, "    return 1"]), ["text", "word number"]);
  // The old side opens a string that the new side doesn't have: the shared line after it is code again.
  const lines = withPieces(linesOfDiff(`--- a/a.py\n+++ b/a.py\n@@ -1,3 +1,2 @@\n-x = ${q}\n-a and b${q}\n+x = 1\n return x`));
  assert.deepEqual(lines.slice(2).map(({ pieces }: any) => pieces[0].kind), ["", "text", "", "word"]);
  for (const { text, pieces } of lines.slice(2)) assert.equal(pieces.map((one: { text: string }) => one.text).join(""), text);
});
test("the theme stays the only class of the page, because the code compares it", () => {
  for (const name of ["app", "scroll", "liquid", "gel", "glass"]) {
    const code = readFileSync(new URL(`../web/${name}.js`, import.meta.url), "utf8");
    assert.doesNotMatch(code, /(documentElement|\bpage)\.classList/, name);
  }
});
test("the handle of the scroll bar covers the whole track, and is gone when everything is in sight", () => {
  assert.equal(handleFor({ seen: 900, long: 900, at: 0, track: 880 }), undefined);
  assert.deepEqual(handleFor({ seen: 900, long: 1800, at: 0, track: 880 }), { size: 440, from: 0 });
  assert.deepEqual(handleFor({ seen: 900, long: 1800, at: 900, track: 880 }), { size: 440, from: 440 });
  assert.deepEqual(handleFor({ seen: 900, long: 90_000, at: 99_999, track: 880 }), { size: 44, from: 836 });
});
test("a diff knows where each line stands in both files", () => {
  const diff = "diff --git a/a.py b/a.py\nindex 1..2 100644\n--- a/a.py\n+++ b/a.py\n@@ -3,3 +3,3 @@ def area(x):\n     a = 1\n--- a comment\n+++ b\n     return a\n\\ No newline at end of file\ndiff --git a/b.py b/b.py\ndeleted file mode 100644\n--- a/b.py\n+++ /dev/null\n@@ -1 +0,0 @@\n-x = 1\n";
  assert.deepEqual(linesOfDiff(diff).map(({ kind, old, now, text }: { kind: string; old?: number; now?: number; text: string }) => [kind, old, now, text]), [
    ["file", undefined, undefined, "a.py"], ["part", undefined, undefined, "def area(x):"], ["same", 3, 3, "    a = 1"], ["cut", 4, undefined, "-- a comment"], ["put", undefined, 4, "++ b"], ["same", 5, 5, "    return a"],
    ["file", undefined, undefined, "b.py, removed"], ["part", undefined, undefined, ""], ["cut", 1, undefined, "x = 1"],
  ]);
});
test("the preview shows the comment without its Markdown signs, and loses no words", () => {
  const blocks: any[] = blocksOf(commentOf(report(), [1, 4]));
  assert.deepEqual(blocks.slice(0, 4).map(({ type }) => type), ["heading", "paragraph", "heading", "list"]);
  assert.deepEqual(blocks[1].parts, [{ text: "Changes one thing it doesn't mention.", bold: true }]);
  assert.deepEqual(blocks[3].items.map(({ deep }: { deep: number }) => deep), [0, 1, 1, 1, 0, 0]);
  const title = blocks.find(({ type, level }) => type === "heading" && level === 3);
  assert.deepEqual(title.parts, [{ text: "area(None) | raises" }]);
  const code = blocks.filter(({ type }) => type === "code");
  assert.deepEqual([code[0].text, code[1].language, code[1].text], ["before: 0\nafter:  raised TypeError: no", "python", "from shapes import area\nprint(area(None, 1))"]);
  assert.equal(blocks.at(-1).type, "small");
  assert.deepEqual(markdownParts("a \\*b\\* `c_d` **e `f`** _g_ h_i_j [k](https://l.m)"), [{ text: "a *b* " }, { text: "c_d", code: true }, { text: " " }, { text: "e ", bold: true }, { text: "f", bold: true, code: true }, { text: " " }, { text: "g", em: true }, { text: " h_i_j " }, { text: "k", link: "https://l.m" }]);
});
test("the example on the start page is a whole check, and tells nothing about the computer it ran on", () => {
  const text = readFileSync(new URL("../web/replays/example.json", import.meta.url), "utf8");
  const { start, events } = JSON.parse(text);
  assert.ok(start.pull && !("repo" in start));
  assert.doesNotMatch(text, /\/home\/|\/Users\/|C:\\\\|AIza|gsk_|nvapi-|sk-or-/);
  const report = events.find(({ type }: { type: string }) => type === "report").report;
  assert.ok(report.surprises.length > 0 && events.some(({ type, resumed }: { type: string; resumed?: boolean }) => type === "worker" && resumed));
});
test("the ravens have a drawing for every moment, also when the clock runs backwards for a bit", async () => {
  const { COLOURS, wingbeat } = await load("ravens");
  const { FRAMES } = await load("frames");
  for (const beats of [0, 0.4, 5.99, 6, 1234.5, -0.0001, -1, -6, -7.3, NaN]) assert.equal(FRAMES[wingbeat(beats)]?.length, COLOURS.length + 1, String(beats));
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(wingbeat), ["f0", "f1", "f2", "f3", "f2", "f1", "f0"]);
});

/** The little of a browser that the modules about glass and springs ask for when they are loaded. */
function pretendPage() {
  const node = () => ({ setAttribute() {}, append() {}, querySelector: () => null });
  const frames: ((time: number) => void)[] = [];
  Object.assign(globalThis, { document: { createElementNS: node, createElement: () => ({ getContext: () => null, setAttribute() {} }), body: { append() {} }, addEventListener() {} }, matchMedia: () => ({ matches: false, addEventListener() {} }), requestAnimationFrame: (work: (time: number) => void) => frames.push(work) });
  return { play(ms: number, from = performance.now()) { for (let time = from; time < from + ms; time += 16) for (const work of frames.splice(0)) work(time); return frames.length; } };
}
test("the edge of the glass bends the light by Snell's law: most at the rim, not at all in the flat middle", async () => {
  pretendPage();
  const { refraction } = await load("glass");
  const aside: number[] = [...refraction(16, 22, 8)];
  assert.ok(aside.every((one, i) => i === 0 || one <= aside[i - 1]), aside.join());
  assert.ok(aside[0] > 10 && aside.at(-1)! < 0.01);
  // Light that falls in at an angle goes on at an angle whose sine is 1.5 times smaller, so it's never bent by more than 48.2 degrees.
  assert.ok(aside[0] < (22 + 8) * Math.tan((48.2 * Math.PI) / 180));
});
test("waves in the liquid glass die down at every width, and never explode", async () => {
  pretendPage();
  const { advance, nodesFor } = await load("liquid");
  for (const width of [120, 280, 358, 680, 1280, 2400]) {
    const count = nodesFor(width);
    const [push, speed, rest] = [0, 1, 2].map(() => new Float32Array(count));
    speed.fill(340, Math.floor(count / 2) - 1, Math.floor(count / 2) + 2);
    const highest = () => Math.max(...push.map(Math.abs));
    let most = 0;
    for (let i = 0; i < 240 * 4; i++) {
      advance(push, speed, rest, width / (count - 1));
      most = Math.max(most, highest());
    }
    assert.ok(most > 0.5 && most < 40, `${width}: ${most}`);
    assert.ok(highest() < 0.01, `${width}: ${highest()} after four seconds`);
  }
});
test("a spring reaches its goal, swings over it a little, and then rests", async () => {
  const page = pretendPage();
  const { springs } = await load("gel");
  let most = 0;
  let busy = true;
  const one = springs({ x: 0 }, (now: { x: number }, _: unknown, moves: boolean) => { most = Math.max(most, now.x); busy = moves; });
  one.to({ x: 100 });
  assert.equal(page.play(4000), 0, "nothing is computed any more");
  assert.deepEqual([one.now.x, busy], [100, false]);
  assert.ok(most > 101 && most < 140, String(most));
});
