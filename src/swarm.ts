import { randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Place, Side } from "./comparison.ts";
import { dockerLines, packages } from "./environment.ts";

/** Both versions run at the same time, so each gets a bit less than half of this computer. */
const CPUS = Math.max(2, Math.floor((availableParallelism() - 1) / 2));

const RUNNER = fileURLToPath(new URL("../sandbox/swarm.py", import.meta.url));

/** How bad each effect usually is for a caller. The rest are real, but rarely worth a person's time on their own. */
const MINOR: ReadonlySet<string> = new Set(["rounding", "message"]);

/** A small Python module with INPUTS and run(x). */
export interface Trial { id: number; name: string; code: string }

/** What one input did on one version. */
export interface Outcome {
  kind: "returned" | "raised" | "timeout" | "crashed";
  text?: string;
  type?: string;
  printed?: string;
  warned?: string[];
  /** The input after the call, when the call changed it. */
  argument?: string;
}

export interface Flight {
  index: number;
  origin: "given" | "varied" | "smaller";
  /** The input: Python code that makes it when `plain`, else a description. */
  x: string;
  plain?: boolean;
  /** How the input prints, when `x` is only its place in the trial's INPUTS. */
  looks?: string;
  old: Outcome;
  new: Outcome;
  places: number[];
}
export interface TrialResult { trial: number; given: number; flights: Flight[]; /** The code that really ran, when it had to be changed so that errors get out. */ code?: string; /** What there is instead of a name it got wrong. */ hint?: string; /** Why the trial couldn't run. */ problem?: string }

/** What a difference means for a caller, the worst first. */
export const EFFECTS = ["breaks", "hangs", "loses", "value", "adds", "order", "shape", "side effect", "error type", "works now", "rounding", "message"] as const;
export type Effect = (typeof EFFECTS)[number];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const rounded = (text = "") => text.replace(/-?\d+\.\d+(?:e[+-]?\d+)?/gi, (number) => Number(number).toPrecision(9));

/** Every kind of lazy sequence is the same to a caller who loops over it. */
const LAZY = /\b(generator|filterfalse|filter|map|zip|zip_longest|enumerate|reversed|chain|islice|starmap|takewhile|dropwhile|compress|accumulate|product|permutations|combinations|cycle|repeat|count|groupby|_grouper|_tee|list_iterator|tuple_iterator|dict_keyiterator|range_iterator|str_iterator|str_ascii_iterator|set_iterator|list_reverseiterator|callable_iterator)\b/g;

/** How two results differ: is something gone, new, in another order, or the same content in another form? */
export function valueEffect(before_ = "", after_ = ""): Effect {
  // The same text as another kind of str is the same content. The name of our own test class isn't part of anybody's result.
  const [old, now] = [before_, after_].map((text) => text.replace(/\b(?:TextSubclass|ShownText)\(('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")\)/g, "$1"));
  const pieces = (text: string) => text.match(/[\p{L}\p{N}_]+/gu) ?? [];
  const [before, after] = [pieces(old), pieces(now)];
  if (before.join("") === after.join("")) return "shape";
  const count = (list: string[]) => list.reduce((map, piece) => map.set(piece, (map.get(piece) ?? 0) + 1), new Map<string, number>());
  const [a, b] = [count(before), count(after)];
  const lacks = (one: Map<string, number>, other: Map<string, number>) => [...one].some(([piece, times]) => (other.get(piece) ?? 0) < times);
  const [missing, extra] = [lacks(a, b), lacks(b, a)];
  if (!missing && !extra) return "order";
  // Words can be cut in other places and lose letters on the way. Numbers stay whole: 12 isn't 1 with something lost.
  const letters = (list: string[]) => count(list.flatMap((piece) => piece.match(/\d+|\p{L}/gu) ?? []));
  if (missing && extra && !lacks(letters(after), letters(before)) && lacks(letters(before), letters(after))) return "loses";
  return missing && !extra ? "loses" : extra && !missing ? "adds" : "value";
}

export function effectOf(old: Outcome, now: Outcome): Effect | undefined {
  if (same(old, now)) return undefined;
  if (old.kind === "returned" && now.kind !== "returned") return now.kind === "timeout" ? "hangs" : "breaks";
  if (old.kind !== "returned" && now.kind === "returned") return "works now";
  if (old.kind !== now.kind || old.type !== now.type) return "error type";
  if (old.text !== now.text && old.kind === "returned" && old.text?.replace(LAZY, "iterator") === now.text?.replace(LAZY, "iterator")) return "message";
  if (old.text !== now.text) return old.kind === "raised" ? "message" : rounded(old.text) === rounded(now.text) ? "rounding" : valueEffect(old.text, now.text);
  return "side effect";
}

/** Differences of one trial that look like one cause: same effect, same errors, same path through the changed code. */
export interface Difference {
  trial: number;
  effect: Effect;
  /** How many of the trial's inputs show it. */
  count: number;
  inputs: number[];
  example: Flight;
  /** Other inputs that show it, as different from the example and each other as possible. */
  others: Flight[];
  /** How the example was made smaller, so that it can be made again. */
  steps?: number[];
  /** Another hash seed made it go away or look different in kind. It only shows in some runs of Python. */
  seeded?: true;
}

const keyOf = (effect: Effect, flight: Flight) => [effect, flight.old.type ?? "", flight.new.type ?? "", flight.places.join(",")].join("|");

/** Up to five more inputs, each with as many new pieces as possible. A side effect often hides among inputs that look alike. */
function variety({ example, inputs }: Difference, flights: Flight[], most = 5): Flight[] {
  const pieces = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? []);
  const seen = pieces(example.x);
  const left = flights.filter((flight) => inputs.includes(flight.index) && flight !== example && flight.x.length < 600);
  const chosen: Flight[] = [];
  while (chosen.length < most && left.length > 0) {
    // New pieces count, and inputs that somebody wrote count more than made ones.
    const worth = (flight: Flight) => [...pieces(flight.x)].filter((piece) => !seen.has(piece)).length + (flight.origin === "given" ? 0.5 : 0) + (flight.plain ? 0.2 : 0);
    const best = left.reduce((a, b) => (worth(b) > worth(a) ? b : a));
    if (worth(best) < 1) break;
    left.splice(left.indexOf(best), 1);
    for (const piece of pieces(best.x)) seen.add(piece);
    chosen.push(best);
  }
  return chosen;
}

export function group(result: TrialResult): Difference[] {
  const groups = new Map<string, Difference>();
  for (const flight of result.flights) {
    const effect = effectOf(flight.old, flight.new);
    if (!effect) continue;
    const key = keyOf(effect, flight);
    const known = groups.get(key);
    if (!known) groups.set(key, { trial: result.trial, effect, count: 1, inputs: [flight.index], example: flight, others: [] });
    else {
      known.count++;
      known.inputs.push(flight.index);
      // An input somebody wrote is easier to believe than a made one, and a short one easier than a long one.
      const better = (a: Flight, b: Flight) => (Boolean(a.plain) !== Boolean(b.plain) ? Boolean(a.plain) : a.origin === b.origin ? a.x.length < b.x.length : a.origin === "given");
      if (better(flight, known.example)) known.example = flight;
    }
  }
  for (const difference of groups.values()) difference.others = variety(difference, result.flights);
  return [...groups.values()].sort((a, b) => EFFECTS.indexOf(a.effect) - EFFECTS.indexOf(b.effect) || b.count - a.count);
}

/** How many examples of one kind get a closer look. What got worse for a caller hides more than one story, what got better rarely does. */
const PLACES: Record<Effect, number> = { breaks: 6, hangs: 3, loses: 6, value: 6, adds: 3, order: 3, shape: 2, "side effect": 3, "error type": 2, "works now": 2, rounding: 1, message: 1 };

const MILD: ReadonlySet<Effect> = new Set(["error type", "works now", "shape", "rounding", "message"]);

/**
 * The differences worth a closer look, at most `limit`. Many trials show the same thing, so they take turns: one from
 * every kind first, then a second example of each, from another trial if possible. The worst kinds choose first, and
 * within a kind the trials that `first` names.
 */
export function pick(differences: Difference[], limit = 18, first: ReadonlySet<number> = new Set()): Difference[] {
  const lines = [...kindsOf(differences).values()].map((list) => {
    const sorted = [...list].sort((a, b) => Number(first.has(b.trial)) - Number(first.has(a.trial)));
    const one = [...new Map([...sorted].reverse().map((difference) => [difference.trial, difference])).values()].reverse();
    return [...one, ...sorted.filter((difference) => !one.includes(difference))].slice(0, PLACES[list[0].effect]);
  }).sort((a, b) => EFFECTS.indexOf(a[0].effect) - EFFECTS.indexOf(b[0].effect));
  const take = (from: Difference[][], most: number) => {
    const taken: Difference[] = [];
    for (let turn = 0; taken.length < most && from.some((line) => line.length > turn); turn++) {
      for (const line of from) if (line[turn] && taken.length < most) taken.push(line[turn]);
    }
    return taken;
  };
  // One error in place of another comes in dozens of kinds. They must not crowd out a result that worked and changed.
  const loud = take(lines.filter(([{ effect }]) => !MILD.has(effect)), limit - Math.min(4, lines.filter(([{ effect }]) => MILD.has(effect)).flat().length));
  const picked = [...loud, ...take(lines.filter(([{ effect }]) => MILD.has(effect)), Math.min(8, limit - loud.length))];
  return picked.sort((a, b) => EFFECTS.indexOf(a.effect) - EFFECTS.indexOf(b.effect));
}

/** Differences from all trials that look like the same thing: same effect, same errors, same changed lines. */
export function kindsOf(differences: Difference[]): Map<string, Difference[]> {
  const kinds = new Map<string, Difference[]>();
  for (const difference of differences) {
    if (MINOR.has(difference.effect)) continue;
    const { example, effect } = difference;
    const message = (outcome: Outcome) => (outcome.kind === "raised" ? `${outcome.type} ${(outcome.text ?? "").replace(/['"][^'"]*['"]|\d+/g, "_").slice(0, 50)}` : outcome.kind);
    const key = [effect, message(example.old), message(example.new), example.places.join(",")].join("|");
    kinds.set(key, [...(kinds.get(key) ?? []), difference]);
  }
  return kinds;
}

interface Spec { id: number; code: string; /** Makes a short script for this input instead of running the inputs. */ script?: string; /** Time for one input. */ seconds?: number; only?: number[]; shrink?: number[] }

export interface SwarmSettings { /** Marks the containers, so that a resumed review can clear what the killed one left running. */ label?: string; dirs: Record<Side, string>; image: string; /** The Python in it that has the packages. */ python?: string; /** Folders that imports start from. */ roots?: string[]; places: Place[]; words?: string[]; numbers?: number[] }

/** Runs trials on both versions. Each version has its own container, without network, secrets or a writable disk. */
export class Swarm {
  readonly #settings: SwarmSettings;
  /** Inputs run so far, on both versions together. */
  runs = 0;

  constructor(settings: SwarmSettings) {
    this.#settings = settings;
  }

  /** Every given input and up to `vary` made ones per trial. */
  async fly(trials: Trial[], vary = 250, onPair?: (trial: number, flight: Flight) => void): Promise<TrialResult[]> {
    return trials.length === 0 ? [] : this.#both(trials.map(({ id, code }) => ({ id, code })), vary, 1, onPair);
  }

  /** Turns each difference into a short script, and runs that on both versions. Made by code, so it can't show anything else. */
  async scripts(trials: Trial[], differences: Difference[]): Promise<Map<Difference, { script: string; old: Outcome; new: Outcome }>> {
    const able = differences.filter(({ example }) => example.plain);
    const results = able.length === 0 ? [] : await this.#both(able.map((difference, i) => ({ id: i, code: trials.find(({ id }) => id === difference.trial)!.code, script: difference.example.x })), 0, 1);
    return new Map(able.flatMap((difference, i) => {
      const { code, flights: [flight] } = results[i];
      const { old, new: now } = difference.example;
      const shows = code && flight && flight.old.kind === old.kind && flight.new.kind === now.kind && flight.old.type === old.type && flight.new.type === now.type && effectOf(flight.old, flight.new);
      return shows ? [[difference, { script: code, old: flight.old, new: flight.new }] as const] : [];
    }));
  }

  /** Runs the example of each difference again, on whatever two versions this swarm has. */
  async again(trials: Trial[], differences: Difference[]): Promise<(Flight | undefined)[]> {
    const specs = differences.map(({ trial, example, steps = [example.index] }, i) => {
      const { code } = trials.find(({ id }) => id === trial)!;
      return steps.length > 1 ? { id: i, code, shrink: steps.slice(0, -1), only: [steps.at(-1)!], seconds: 5 } : { id: i, code, only: [steps[0]], seconds: 5 };
    });
    return differences.length === 0 ? [] : (await this.#both(specs, 250, 1)).map(({ flights }) => flights[0]);
  }

  /**
   * Keeps only differences that come back exactly, twice more, with other hash seeds and in new containers. When only
   * the new version changes with the seed, that isn't noise: something that was sure is up to chance now. Then the first
   * seed has to show the same thing again.
   */
  async confirm(trials: Trial[], differences: Difference[], vary = 250): Promise<Difference[]> {
    if (differences.length === 0) return [];
    const specs = trials.flatMap(({ id, code }) => {
      const only = differences.filter((difference) => difference.trial === id).map((difference) => difference.example.index);
      // Five times the time: something that hangs still hangs, something that was only slow gets done.
      return only.length > 0 ? [{ id, code, only: [...new Set(only)], seconds: 10 }] : [];
    });
    const rounds = await Promise.all([2, 3].map((seed) => this.#both(specs, vary, seed)));
    const find = (round: TrialResult[], { trial, example }: Difference) => round.find((result) => result.trial === trial)?.flights.find((flight) => flight.index === example.index);
    const exact = (again: Flight | undefined, { example }: Difference) => Boolean(again) && same(again!.old, example.old) && same(again!.new, example.new);
    const steady = new Set(differences.filter((difference) => rounds.every((round) => exact(find(round, difference), difference))));
    // The order of a set may change with the seed on both versions. Then the same content in another order proves nothing.
    const sure = differences.filter((difference) => !steady.has(difference) && rounds.every((round) => {
      const [again, old] = [find(round, difference)?.old, difference.example.old];
      return again && (same(again, old) || (difference.effect !== "order" && effectOf(old, again) === "order"));
    }));
    const third = sure.length === 0 ? [] : await this.#both(specs.flatMap((spec) => { const only = spec.only.filter((index) => sure.some(({ trial, example }) => trial === spec.id && example.index === index)); return only.length > 0 ? [{ ...spec, only }] : []; }), vary, 1);
    const back = new Set(sure.filter((difference) => exact(find(third, difference), difference)));
    const always = (difference: Difference) => rounds.every((round) => { const again = find(round, difference)!; return effectOf(again.old, again.new) === difference.effect; });
    return differences.flatMap((difference) => (steady.has(difference) ? [difference] : !back.has(difference) ? [] : always(difference) ? [difference] : [{ ...difference, seeded: true as const }]));
  }

  /** Looks for a smaller input with the same effect, a few steps at a time. */
  async shrink(trials: Trial[], differences: Difference[], vary = 250, rounds = 4): Promise<Difference[]> {
    let current = differences.map((difference) => ({ ...difference, steps: difference.steps ?? [difference.example.index] }));
    const done = new Set<Difference>();
    for (let round = 0; round < rounds; round++) {
      const open = current.filter((difference) => !done.has(difference));
      if (open.length === 0) break;
      const specs = open.map((difference, i) => ({ id: i, code: trials.find(({ id }) => id === difference.trial)!.code, shrink: difference.steps }));
      const results = await this.#both(specs, vary, 1);
      open.forEach((difference, i) => {
        const same = (results.find(({ trial }) => trial === i)?.flights ?? []).filter((flight) => {
          const effect = effectOf(flight.old, flight.new);
          return effect === difference.effect && flight.old.type === difference.example.old.type && flight.new.type === difference.example.new.type && flight.x.length < difference.example.x.length && (flight.plain || !difference.example.plain);
        });
        const best = same.sort((a, b) => a.x.length - b.x.length)[0];
        if (!best) return void done.add(difference);
        difference.steps = [...difference.steps, best.index];
        difference.example = best;
      });
    }
    return current;
  }

  async #both(specs: Spec[], vary: number, seed: number, onPair?: (trial: number, flight: Flight) => void): Promise<TrialResult[]> {
    const sides = { old: new Map<number, Loaded>(), new: new Map<number, Loaded>() };
    const pair = (trial: number, index: number): Flight | undefined => {
      const [before, after] = [sides.old.get(trial)?.inputs.get(index), sides.new.get(trial)?.inputs.get(index)];
      if (!before || !after) return undefined;
      // Only one side ran out of time, and the other wasn't quick either: that's the clock, not the code.
      if ((before.outcome.kind === "timeout") !== (after.outcome.kind === "timeout") && Math.min(before.ms, after.ms) > 250) return undefined;
      return { index, origin: before.origin, x: before.x, ...(before.plain ? { plain: true } : {}), ...(before.looks ? { looks: before.looks } : {}), old: before.outcome, new: after.outcome, places: [...new Set([...before.places, ...after.places])].sort((x, y) => x - y) };
    };
    const read = (side: Side) => this.#side(side, specs, vary, seed, sides[side], (trial, index) => {
      const flight = onPair && pair(trial, index);
      if (flight) onPair(trial, flight);
    });
    await Promise.all([read("old"), read("new")]);
    return specs.map(({ id }) => {
      const [a, b] = [sides.old.get(id), sides.new.get(id)];
      const problem = a ? a.problem : "The trial gave no answer on the old version";
      const flights = [...(a?.inputs.keys() ?? [])].flatMap((index) => {
        const flight = pair(id, index);
        if (flight) return [flight];
        if (!b?.problem) return []; // one side ran out of time before this input
        // A trial that only loads on the old version is a difference for every caller.
        const before = a!.inputs.get(index)!;
        return [{ index, origin: before.origin, x: before.x, old: before.outcome, new: { kind: "raised" as const, type: b.type, text: b.problem }, places: before.places }];
      });
      this.runs += flights.length * 2;
      return { trial: id, given: a?.given ?? 0, flights, ...(a?.code ? { code: a.code } : {}), ...(problem ? { problem } : {}), ...(a?.hint ? { hint: a.hint } : {}) };
    });
  }

  async #side(side: Side, specs: Spec[], vary: number, seed: number, found: Map<number, Loaded>, onInput: (trial: number, index: number) => void): Promise<void> {
    const { dirs, image, python = "python", places, roots, words = [], numbers = [] } = this.#settings;
    const folder = mkdtempSync(join(tmpdir(), "two-ravens-job-"));
    const mark = `two-ravens:${randomBytes(12).toString("hex")}:`;
    let finished = false;
    try {
      chmodSync(folder, 0o755); // the container runs as another user
      const changed = places.flatMap((place, index) => (place[side][1] > 0 ? [[index, place.path, ...place[side]]] : []));
      writeFileSync(join(folder, "job.json"), JSON.stringify({ trials: specs, places: changed, ...(roots ? { roots } : {}), vary, words, numbers, parallel: CPUS }));
      await dockerLines([
        "run", "--rm", ...(this.#settings.label ? ["--label", this.#settings.label] : []), "--network", "none", "--read-only", "--tmpfs", "/tmp:size=64m", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
        "--user", "65534:65534", "--pids-limit", "256", "--memory", "1g", "--memory-swap", "1g", "--cpus", String(CPUS),
        "--mount", `type=bind,src=${dirs[side]},dst=/repo,readonly`, "--mount", `type=bind,src=${folder},dst=/job,readonly`, "--mount", `type=bind,src=${RUNNER},dst=/swarm.py,readonly`, ...packages,
        "-e", `TWO_RAVENS_MARK=${mark}`, "-e", `PYTHONHASHSEED=${seed}`, "-e", "PYTHONDONTWRITEBYTECODE=1", "-w", "/tmp", image, "timeout", "-k", "2", "100", python, "/swarm.py",
      ], 120_000, (line) => {
        if (!line.startsWith(mark)) return;
        const entry = JSON.parse(line.slice(mark.length));
        if (entry.done) finished = true;
        else if (entry.load) {
          found.set(entry.trial, { given: entry.given ?? 0, inputs: new Map(), ...(entry.code ? { code: entry.code } : {}), ...(entry.load.kind === "ok" ? {} : { problem: `${entry.load.type}: ${entry.load.text}`, type: entry.load.type }) });
        } else if (entry.input !== undefined) {
          found.get(entry.trial)?.inputs.set(entry.input, { origin: entry.origin, x: entry.x, plain: entry.plain, looks: entry.looks, outcome: entry.outcome, places: entry.places, ms: entry.ms ?? 0 });
          if (entry.hint) found.get(entry.trial)!.hint ??= entry.hint;
          onInput(entry.trial, entry.input);
        }
      }).catch((error: Error) => {
        throw new Error(`Sandbox failed: ${error.message.slice(0, 500)}`);
      });
      // Without this line the runner itself was cut off. That must never look like "nothing differs".
      if (!finished) throw new Error("Sandbox failed: the runner stopped before it was done");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }
}

interface Loaded { given: number; /** What there is instead of a name that a trial got wrong. */ hint?: string; code?: string; problem?: string; type?: string; inputs: Map<number, { origin: Flight["origin"]; x: string; plain?: boolean; looks?: string; outcome: Outcome; places: number[]; ms: number }> }
