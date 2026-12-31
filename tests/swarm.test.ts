import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, test } from "node:test";
import { Comparison } from "../src/comparison.ts";
import { readContext } from "../src/context.ts";
import { reduce } from "../src/flock.ts";
import { Swarm, effectOf, group, pick, type Difference, type Outcome, type Trial, type TrialResult } from "../src/swarm.ts";
import { library } from "./library.ts";

const { root, repo } = library();
let comparison: Comparison;
let swarm: Swarm;
before(() => {
  comparison = new Comparison(repo, "HEAD~1", "HEAD");
  swarm = new Swarm({ dirs: comparison.dirs, image: comparison.image, python: comparison.python, places: comparison.places });
});
after(() => {
  comparison.close();
  rmSync(root, { recursive: true, force: true });
});
const trial = (code: string, id = 1): Trial => ({ id, name: `t${id}`, code });
const fly = async (code: string, vary?: number): Promise<TrialResult> => (await swarm.fly([trial(code)], vary))[0];
const CALL = (inputs: string) => `from shapes import double\nINPUTS = ${inputs}\ndef run(x):\n    n, times = x\n    return double(n, times)\n`;

test("one ordinary input is enough to find the None that nobody wrote", async () => {
  const result = await fly(CALL("[(4, 1)]"));
  const [worst] = group(result);
  assert.equal(worst.effect, "breaks");
  assert.equal(worst.example.x, "(None, 1)");
  assert.deepEqual([worst.example.old.text, worst.example.new.type], ["0", "TypeError"]);
  assert.ok(result.flights.length > 20);
});
test("a list that is made longer finds a limit", async () => {
  const result = await fly("from shapes import size\nINPUTS = [list(range(9))]\ndef run(x):\n    return size(x), size([str(i) for i in range(len(x or []) * 20)])\n");
  assert.ok(group(result).some(({ example }) => example.old.text !== example.new.text));
});
test("both versions get the same inputs, twice in a row", async () => {
  const [a, b] = [await fly(CALL("[(4, 1), ([1, 2], 3), ('ab', 2.5)]")), await fly(CALL("[(4, 1), ([1, 2], 3), ('ab', 2.5)]"))];
  assert.deepEqual(a.flights.map(({ x }) => x), b.flights.map(({ x }) => x));
});
test("one input can't disturb the next", async () => {
  const { flights } = await fly("import shapes\nINPUTS = [1, 2, 3]\ndef run(x):\n    shapes.count = getattr(shapes, 'count', 0) + 1\n    return shapes.count\n", 0);
  assert.deepEqual(flights.map(({ old }) => old.text), ["1", "1", "1"]);
});
test("an input that hangs or crashes stops only itself", async () => {
  const { flights } = await fly("import os, time\nINPUTS = ['hang', 'crash', 'fine']\ndef run(x):\n    if x == 'hang': time.sleep(60)\n    if x == 'crash': os.abort()\n    return x\n", 0);
  assert.deepEqual(flights.map(({ old }) => old.kind), ["timeout", "crashed", "returned"]);
});
test("a trial can't hide an error by catching it", async () => {
  const { flights, code } = await fly("from shapes import double\nINPUTS = [None]\ndef run(x):\n    try:\n        return double(x)\n    except Exception:\n        return 'fine'\n", 0);
  assert.equal(flights[0].new.type, "TypeError");
  assert.doesNotMatch(code!, /except/);
});
test("showing an input doesn't use it up, and lazy results are read to the end", async () => {
  const { flights } = await fly("INPUTS = [iter([1, 2])]\ndef run(x):\n    return (n * 2 for n in x)\n", 0);
  assert.equal(flights[0].old.text, "iterator[2, 4]");
});
test("chance, the clock and names of temporary files are no difference", async () => {
  const result = await fly("import datetime, os, random, secrets, tempfile, time, uuid\nfrom shapes import double\nINPUTS = [(1, 1), (2, 1)]\ndef run(x):\n    with open('note.txt', 'x') as handle:\n        handle.write('one file for each input')\n    return tempfile.mkdtemp(), tempfile.NamedTemporaryFile().name, uuid.uuid4(), random.random(), random.Random().random(), secrets.token_hex(4), os.urandom(2), time.time(), datetime.datetime.now(), str(datetime.datetime.now(datetime.timezone.utc)), double(*x)\n", 0);
  assert.deepEqual(result.flights.map(({ old, new: now }) => [old.kind, old.text === now.text]), [["returned", true], ["returned", true]]);
  assert.match(result.flights[0].old.text!, /<now>, datetime|<now>, <now>, '<now>'/);
});
test("the network is off, the disk is read-only and secrets aren't there", async () => {
  const { flights } = await fly("import os, socket\nINPUTS = ['net', 'disk', 'env']\ndef run(x):\n    if x == 'net': return socket.create_connection(('1.1.1.1', 53), 1)\n    if x == 'disk': return open('/repo/new.txt', 'w')\n    return [name for name in os.environ if ('KEY' in name or 'TWO_RAVENS' in name) and name != 'GPG_KEY']\n", 0);
  assert.deepEqual(flights.map(({ old }) => old.type ?? old.text), ["OSError", "OSError", "[]"]);
});
test("results that change from run to run are not confirmed", async () => {
  const trials = [trial("import random, time\nINPUTS = [1]\ndef run(x):\n    return time.time_ns()\n"), trial(CALL("[(None, 1)]"), 2)];
  const found = (await swarm.fly(trials, 0)).flatMap(group);
  assert.deepEqual((await swarm.confirm(trials, found, 0)).map(({ trial: id }) => id), [2]);
});
test("a result that only the new version leaves to chance is confirmed, and an order that both do isn't", async () => {
  // size() stops at 100 in the new version. Whether that shows depends on the hash seed here, as with a broken hash table.
  const LOST = (word: string) => `from shapes import size\nINPUTS = ['${word}']\ndef run(x):\n    return size(list(range(300))) == 300 or hash(x) % 2 == 0\n`;
  const ORDER = "from shapes import size\nINPUTS = [['a', 'b', 'c', 'd', 'e', 'f', 'g']]\ndef run(x):\n    return list(set(x)) if size(list(range(300))) == 300 else sorted(x)\n";
  const trials = [...[..."abcdefghijkl"].map((word, i) => trial(LOST(word), i + 1)), trial(ORDER, 20)];
  const found = (await swarm.fly(trials, 0)).flatMap(group);
  assert.ok(found.some(({ trial: id }) => id === 20) && found.length > 3);
  const confirmed = await swarm.confirm(trials, found, 0);
  assert.deepEqual(confirmed.map(({ trial: id }) => id), found.map(({ trial: id }) => id).filter((id) => id !== 20));
  assert.ok(confirmed.some(({ seeded }) => seeded));
  // Both versions mix the order, and the new one loses the numbers above 99 every time. That isn't up to chance.
  const loses = [trial("from shapes import size\nINPUTS = [['a', 'b', 'c', 'd', 'e', 'f', 'g']]\ndef run(x):\n    return list(set(x)), size(list(range(300)))\n")];
  assert.deepEqual((await swarm.confirm(loses, group((await swarm.fly(loses, 0))[0]), 0)).map(({ seeded }) => seeded), [undefined]);
});
test("examples get smaller, and the short script shows the same", async () => {
  const trials = [trial("from shapes import size\nimport json\nINPUTS = [[list(range(300)), 'some text']]\ndef run(x):\n    items, note = x\n    return size(items)\n")];
  const [small] = await swarm.shrink(trials, group((await swarm.fly(trials, 0))[0]).slice(0, 1), 0);
  assert.ok(small.example.x.length < 1000);
  const { script, old, new: now } = (await swarm.scripts(trials, [small])).get(small)!;
  assert.match(script, /^from shapes import size\n/);
  assert.doesNotMatch(script, /INPUTS|json|def run/);
  assert.notEqual(old.printed, now.printed);
});
test("an object that prints as something else is shown as the code that made it", async () => {
  const LABEL = "from shapes import double\nclass Label:\n    def __init__(self, n, twice=1):\n        self.n, self.twice = n, twice\n    def __repr__(self):\n        return repr(self.n)\n";
  const run = "def run(x):\n    label, note = x\n    return double(label.n, label.twice)\n";
  // Written out: the input is the author's own words. Made by a loop: its place in INPUTS, and how it prints.
  const trials = [trial(`${LABEL}INPUTS = [(Label(None, twice=3), {'a': 1})]\n${run}`), trial(`${LABEL}INPUTS = [(Label(n), {'a': 1}) for n in (2, None)]\n${run}`, 2)];
  const found = (await swarm.fly(trials, 20)).map((result) => group(result)[0]);
  assert.match(found[0].example.x, /^\(Label\(None, twice=3\), /);
  assert.match(found[1].example.x, /INPUTS\[1\]/);
  assert.match(found[1].example.looks!, /^\(None, /);
  const small = await swarm.shrink(trials, found, 20);
  const scripts = await swarm.scripts(trials, small);
  for (const difference of small) assert.deepEqual([scripts.get(difference)?.old.printed?.trim(), scripts.get(difference)?.new.type], ["0", "TypeError"]);
  assert.match(scripts.get(small[1])!.script, /INPUTS = /);
});
test("a text that shows as something else is among the made inputs, and its script runs", async () => {
  const trials = [trial("import shapes\nINPUTS = ['a b']\ndef run(x):\n    return shapes.double(None if str(x) == 'shown' else 1)\n")];
  const [found] = group((await swarm.fly(trials))[0]).filter(({ effect }) => effect === "breaks");
  assert.match(found.example.x, /^type\("Shown"/);
  assert.equal((await swarm.scripts(trials, [found])).get(found)?.new.type, "TypeError");
});
test("knows which changed lines ran, also behind a private name", async () => {
  const context = await readContext(comparison);
  const name = context.changed.find((item) => item.name === "Box._name")!;
  assert.equal(name.public, false);
  assert.deepEqual(name.entries?.map((entry) => entry.name), ["Box.show"]);
  assert.match(context.usage, /double\(4\)/);
  assert.match(context.tests[0].code, /test_double/);
  const report = reduce(await fly("from shapes import Box\nINPUTS = [' a ']\ndef run(x):\n    return Box(x).show()\n", 0));
  assert.deepEqual([report.reached.length, report.marks], [1, "s"]);
});
test("a trial can't swap parts of the library, but it may set options and pass its own things in", async () => {
  const run = "\nINPUTS = [1]\ndef run(x):\n    ";
  for (const line of ["shapes.size = len", "setattr(shapes, 'Box', dict)", "patch('shapes.size', len).start()", "patch.object(shapes, 'size').start()"]) assert.match((await fly(`import shapes\nfrom unittest.mock import patch${run}${line}\n    return 1\n`, 0)).problem ?? "", /it replaces/, line);
  for (const line of ["shapes.limit = 3", "patch('os.path.sep', '/').start()", "box = shapes.Box('a'); box.show = len"]) assert.equal((await fly(`import shapes\nfrom unittest.mock import patch${run}${line}\n    return 1\n`, 0)).problem, undefined, line);
});
test("a forgotten import is added, and a wrong name gets the right ones to choose from", async () => {
  const good = await fly("from shapes import double\nINPUTS = list(itertools.product([1, 2], [3]))\ndef run(x):\n    return double(*x), json.dumps(x)\n", 0);
  assert.deepEqual([good.problem, good.flights.length], [undefined, 2]);
  assert.match(good.code!, /^import itertools, json\n/);
  assert.match((await fly("from shapes import dubble\nINPUTS = [1]\ndef run(x):\n    return dubble(x)\n")).problem!, /cannot import name 'dubble'.* offers: .*\bdouble\b/);
  const lost = await fly("import shapes\nINPUTS = ['a', 'b', 'c']\ndef run(x):\n    return shapes.Box(x).display()\n");
  assert.match(reduce(lost).problem!, /most inputs raise.*'Box' object has no attribute 'display'.*Box offers: .*\bshow\b/);
});
test("a trial that doesn't load says why", async () => {
  assert.match((await fly("from shapes import nothing\nINPUTS = [1]\ndef run(x):\n    return x\n")).problem!, /ImportError/);
});

const returned = (text: string): Outcome => ({ kind: "returned", text });
test("names what happened to a caller", () => {
  const cases: [Outcome, Outcome, string | undefined][] = [
    [returned("1"), returned("1"), undefined],
    [returned("1"), { kind: "raised", type: "TypeError", text: "" }, "breaks"],
    [returned("1"), { kind: "timeout" }, "hangs"],
    [{ kind: "raised", type: "KeyError", text: "" }, returned("1"), "works now"],
    [{ kind: "raised", type: "KeyError", text: "" }, { kind: "raised", type: "ValueError", text: "" }, "error type"],
    [{ kind: "raised", type: "KeyError", text: "a" }, { kind: "raised", type: "KeyError", text: "b" }, "message"],
    [returned("['a', 'b', 'b']"), returned("['a', 'b']"), "loses"],
    [returned("('file', '.tarfile', '.tar')"), returned("('filefile', '.tar')"), "loses"],
    [returned("{'max': TextSubclass('1.0.0')}"), returned("{'max': '1.0.0'}"), "shape"],
    [returned("[TextSubclass('a b'), 'c']"), returned("['a']"), "loses"],
    [returned("('a.b', 'c')"), returned("('a', 'b.c')"), "shape"],
    [returned("12"), returned("1"), "value"],
    [returned("['a']"), returned("['a', 'b']"), "adds"],
    [returned("['a', 'b']"), returned("['b', 'a']"), "order"],
    [returned("['a', 'b']"), returned("('a', 'b')"), "shape"],
    [returned("0.30000000000000004"), returned("0.3"), "rounding"],
    [returned("('filterfalse', 1)"), returned("('generator', 1)"), "message"],
    [returned("1"), { ...returned("1"), printed: "x" }, "side effect"],
  ];
  for (const [old, now, effect] of cases) assert.equal(effectOf(old, now), effect, JSON.stringify([old, now]));
});
test("picks every kind of difference before a second one of the same kind", () => {
  const make = (trialId: number, effect: Difference["effect"], places: number[]): Difference => ({ trial: trialId, effect, count: 1, inputs: [0], others: [], example: { index: 0, origin: "given", x: "1", old: returned("1"), new: returned("2"), places } });
  const many = Array.from({ length: 20 }, (_, i) => make(i, "value", [0]));
  const picked = pick([...many, make(30, "breaks", [1]), make(31, "message", [1])], 10);
  assert.equal(picked[0].effect, "breaks");
  assert.equal(picked.length, 7); // six of the common kind, and wording never
  // What got better takes no places from what got worse, and the trials that aim best go first.
  const better = Array.from({ length: 9 }, (_, i) => make(40 + i, "works now", [i % 2]));
  const mixed = pick([...better, ...many], 8, new Set([17]));
  assert.deepEqual([mixed.filter(({ effect }) => effect === "works now").length, mixed.filter(({ effect }) => effect === "value").length], [4, 4]);
  assert.ok(mixed.some(({ trial }) => trial === 17));
  // Twenty kinds of failing in another way leave room for the one result that changed.
  const errors = Array.from({ length: 20 }, (_, i) => make(60 + i, "error type", [i]));
  const crowded = pick([...errors, make(90, "value", [50])]);
  assert.deepEqual([crowded.length, crowded.some(({ trial }) => trial === 90)], [9, true]);
});
