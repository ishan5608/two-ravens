import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Comparison } from "./comparison.ts";
import { docker } from "./environment.ts";
import { isolation } from "./sandbox.ts";

const READER = fileURLToPath(new URL("../sandbox/context.py", import.meta.url));

export interface ChangedFunction {
  path: string;
  module: string;
  name: string;
  public: boolean;
  exportedFrom?: string;
  old?: string;
  new?: string;
  class?: { name: string; bases: string[]; doc: string; init?: string };
  entries?: { module: string; name: string; signature: string; through: string[] }[];
}

export interface Context {
  changed: ChangedFunction[];
  /** Numbers of changed places outside functions. They run when the package is imported, so every input runs them. */
  outside: number[];
  tests: { path: string; code: string }[];
  /** The import lines of those test files. */
  imports: Record<string, string>;
  /** Examples from the README. */
  usage: string;
  /** What the package offers at its top level. */
  api: string[];
  /** The names it offers there, and the names of its top-level packages. */
  offered: string[];
  packages: string[];
  /** Words and numbers that appear in the change: good material for more inputs. */
  words: string[];
  numbers: number[];
}

/** Reads both versions without running them. It happens in a container too, because the files come from a stranger. */
export async function readContext(comparison: Comparison): Promise<Context> {
  const folder = mkdtempSync(join(tmpdir(), "two-ravens-context-"));
  try {
    chmodSync(folder, 0o755);
    writeFileSync(join(folder, "job.json"), JSON.stringify({ places: comparison.places, roots: comparison.roots }));
    const mount = (from: string, to: string) => ["--mount", `type=bind,src=${from},dst=${to},readonly`];
    return JSON.parse(await docker(["run", "--rm", ...isolation, ...mount(comparison.dirs.old, "/old"), ...mount(comparison.dirs.new, "/new"), ...mount(folder, "/job"), ...mount(READER, "/read.py"), comparison.image, "python", "-I", "/read.py"], 90_000)) as Context;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The context as text for a model. */
export function describeContext({ changed, tests, imports, usage, api }: Context): string {
  const functions = changed.map((item) => {
    const lines = [`## ${item.module}.${item.name}${item.public ? "" : " (private)"}`];
    if (item.exportedFrom) lines.push(`Import it with: from ${item.exportedFrom} import ${item.name.split(".")[0]}`);
    if (item.class) lines.push(`Method of class ${item.class.name}(${item.class.bases.join(", ")})${item.class.init ? `, made with ${item.class.init}` : ""}${item.class.doc ? `\nClass documentation: ${item.class.doc}` : ""}`);
    for (const entry of item.entries ?? []) lines.push(`Reached through the public ${entry.module}.${entry.name}: ${entry.signature}  (${entry.through.join(" -> ")})`);
    lines.push(item.old === undefined ? "Not in the old version." : `Old version:\n\`\`\`python\n${item.old}\n\`\`\``);
    lines.push(item.new === undefined ? "Not in the new version." : `New version:\n\`\`\`python\n${item.new}\n\`\`\``);
    return lines.join("\n");
  });
  const examples = Object.entries(imports).map(([path, lines]) => [`# ${path}\n${lines}`, ...tests.filter((item) => item.path === path).map(({ code }) => code)].join("\n\n"));
  const start = [usage && `# How the project is used (from its README)\n\`\`\`python\n${usage.trim()}\n\`\`\``, api.length > 0 && `# What the package offers\n${api.join("\n")}`].filter(Boolean).join("\n\n");
  return `${start ? `${start}\n\n` : ""}# Changed functions\n${functions.join("\n\n") || "(only code outside functions changed)"}${examples.length > 0 ? `\n\n# From the project's tests: how these functions are really called\n\`\`\`python\n${examples.join("\n\n")}\n\`\`\`` : ""}`;
}
