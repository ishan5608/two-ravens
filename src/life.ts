import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Comparison } from "./comparison.ts";
import type { Context } from "./context.ts";
import { docker, packages } from "./environment.ts";
import { isolation } from "./sandbox.ts";

const LOOK = fileURLToPath(new URL("../sandbox/life.py", import.meta.url));

/** The public classes that a change touches, three at most. */
export function touchedClasses(changed: Context["changed"]): { from: string; name: string }[] {
  const all = changed.filter(({ class: owner, module, exportedFrom }) => owner && !owner.name.startsWith("_") && (exportedFrom || !/(^|\.)_/.test(module))).map((item) => ({ from: item.exportedFrom ?? item.module, name: item.class!.name }));
  return [...new Map(all.map((one) => [one.name, one])).values()].slice(0, 3);
}

/** The life of an object as a trial: made, one setting changed, taken through a copy, and looked at. */
export const lifeTrial = ({ from, name }: { from: string; name: string }, inputs: string[]): { name: string; code: string } => ({
  name: `every setting of ${name}, then a copy`,
  code: `import copy
import pickle
from ${from} import ${name}

OBJECTS = [
${inputs.map((one) => `    ${one},`).join("\n")}
]
INPUTS = [(*one, way) for one in OBJECTS for way in ("as it is", "copy", "deepcopy", "pickle")]

def run(x):
    arguments, path, value, way = x
    thing = ${name}(*arguments)
    part = thing
    for step in path[:-1]:
        part = getattr(part, step)
    if path:
        setattr(part, path[-1], value)
    other = {"as it is": lambda: thing, "copy": lambda: copy.copy(thing), "deepcopy": lambda: copy.deepcopy(thing), "pickle": lambda: pickle.loads(pickle.dumps(thing))}[way]()
    left = other
    for step in path:
        left = getattr(left, step)
    return str(other), left if path else None, other == thing`,
});

/**
 * Trials that need no model. Small models rarely think of setting something on a part of an object before they copy it, and
 * that is where copies lose things. Code finds the settings by trying them, on objects made the way the project's tests do.
 */
export async function lifeTrials(comparison: Comparison, { changed, tests }: Pick<Context, "changed" | "tests">): Promise<{ name: string; code: string }[]> {
  const classes = touchedClasses(changed);
  if (classes.length === 0 || tests.length === 0) return [];
  const folder = mkdtempSync(join(tmpdir(), "two-ravens-life-"));
  try {
    chmodSync(folder, 0o755);
    writeFileSync(join(folder, "job.json"), JSON.stringify({ classes, tests: tests.map(({ code }) => code), roots: comparison.roots ?? ["", "src", "lib"] }));
    const mount = (source: string, target: string) => ["--mount", `type=bind,src=${source},dst=${target},readonly`];
    const found = JSON.parse(await docker(["run", "--rm", ...isolation, ...mount(comparison.dirs.new, "/repo"), ...mount(folder, "/job"), ...mount(LOOK, "/life.py"), ...packages, "-e", "PYTHONDONTWRITEBYTECODE=1", "-w", "/tmp", comparison.image, comparison.python ?? "python", "/life.py"], 40_000)) as Record<string, string[]>;
    return classes.filter(({ name }) => found[name]?.length > 0).map((one) => lifeTrial(one, found[one.name]));
  } catch {
    return []; // An extra. The review doesn't depend on it.
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
