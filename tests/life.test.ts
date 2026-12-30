import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, test } from "node:test";
import { Comparison } from "../src/comparison.ts";
import type { Context } from "../src/context.ts";
import { insideJob } from "../src/flock.ts";
import { lifeTrials, touchedClasses } from "../src/life.ts";
import { library } from "./library.ts";

const { root, repo } = library();
after(() => rmSync(root, { recursive: true, force: true }));
const box = (more: object = {}) => ({ path: "shapes.py", module: "shapes", name: "Box.show", public: true, class: { name: "Box", bases: [], doc: "" }, ...more });

test("objects of the changed classes are made the way the project's tests do", async () => {
  const comparison = new Comparison(repo, "HEAD~1", "HEAD");
  try {
    const tests = [{ path: "tests/test_box.py", code: "def test_box():\n    assert Box('a').show()\n    assert Box(unknown).show()\n" }];
    const [trial, ...rest] = await lifeTrials(comparison, { changed: [box()], tests });
    assert.equal(rest.length, 0);
    assert.match(trial.code, /^from shapes import Box$/m);
    assert.match(trial.code, /^    \(\('a',\), \(\), None\),$/m);
    assert.equal(insideJob(trial.code), undefined);
    assert.deepEqual(await lifeTrials(comparison, { changed: [box()], tests: [] }), []);
  } finally {
    comparison.close();
  }
});
test("only classes that callers can reach, each once, three at most", () => {
  const changed = [box(), box({ name: "Box.size" }), box({ class: { name: "_Part", bases: [], doc: "" } }), box({ module: "shapes._inner", class: { name: "Inner", bases: [], doc: "" } }), box({ module: "shapes._more", exportedFrom: "shapes", class: { name: "More", bases: [], doc: "" } }), box({ class: undefined })];
  assert.deepEqual(touchedClasses(changed as Context["changed"]), [{ from: "shapes", name: "Box" }, { from: "shapes", name: "More" }]);
});
