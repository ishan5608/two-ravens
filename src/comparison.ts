import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { prepareEnvironment, type Environment } from "./environment.ts";
import { runProbe, traceProbe } from "./sandbox.ts";
import { judge, type Outcome, type Verdict } from "./verdict.ts";

export type Side = "old" | "new";

/** One changed place in the code: [first line, number of lines] on each side. */
export interface Place {
  path: string;
  old: [number, number];
  new: [number, number];
}

export interface Receipt {
  baseSha: string;
  headSha: string;
  probe: string;
  verdict: Verdict;
  base: Outcome[];
  head: Outcome[];
  /** Indexes of the changed places the probe ran, on either side. */
  reached: number[];
}

const MAX_BUFFER = 512 * 1024 * 1024;

function git(repo: string, ...args: string[]): Buffer {
  return execFileSync("git", ["-C", repo, ...args], { maxBuffer: MAX_BUFFER, stdio: ["ignore", "pipe", "pipe"] });
}

function resolveCommit(repo: string, ref: string): string {
  return git(repo, "rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`).toString().trim();
}

const CODE_ONLY = ["--", "*.py", ":(exclude,glob)**/tests/**", ":(exclude,glob)**/test_*.py"];

export function parsePlaces(diff: string): Place[] {
  const places: Place[] = [];
  let path = "";
  for (const line of diff.split("\n")) {
    if (line.startsWith("--- a/")) path = line.slice(6);
    if (line.startsWith("+++ b/")) path = line.slice(6);
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) places.push({ path, old: [Number(hunk[1]), Number(hunk[2] ?? 1)], new: [Number(hunk[3]), Number(hunk[4] ?? 1)] });
  }
  return places;
}

/** Both versions of a pull request, copied out of git so the user's checkout is never touched. */
export class Comparison {
  readonly baseSha: string;
  readonly headSha: string;
  /** The change to Python code outside the tests. */
  readonly diff: string;
  readonly places: Place[];
  /** The message of the newest commit, used when there is no pull request description. */
  readonly message: string;
  readonly #work: string;
  readonly #dirs: Record<Side, string>;
  #probes = 0;
  #environment?: Environment;

  constructor(repo: string, baseRef: string, headRef: string) {
    this.baseSha = resolveCommit(repo, baseRef);
    this.headSha = resolveCommit(repo, headRef);
    this.message = git(repo, "log", "-1", "--format=%B", this.headSha).toString().trim();
    const diff = (context: number) =>
      git(repo, "-c", "core.quotePath=false", "diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/", `-U${context}`, this.baseSha, this.headSha, ...CODE_ONLY).toString();
    this.diff = diff(8);
    this.places = parsePlaces(diff(0));
    this.#work = realpathSync(mkdtempSync(join(tmpdir(), "two-ravens-")));
    this.#dirs = { old: join(this.#work, "old"), new: join(this.#work, "new") };
    try {
      chmodSync(this.#work, 0o755); // the container runs as another user
      for (const [side, sha] of [["old", this.baseSha], ["new", this.headSha]] as const) {
        mkdirSync(this.#dirs[side]);
        execFileSync("tar", ["-x", "-C", this.#dirs[side]], { input: git(repo, "archive", "--format=tar", sha) });
      }
    } catch (error) {
      this.close();
      throw error;
    }
  }

  /** Installs what the project needs. Without this, probes see Python's standard library only. */
  async prepare(say?: (line: string) => void): Promise<void> {
    this.#environment = await prepareEnvironment(this.#dirs.new, say);
  }

  get note(): string | undefined {
    return this.#environment?.note;
  }

  close(): void {
    rmSync(this.#work, { recursive: true, force: true });
  }

  read(side: Side, path: string): string {
    // The pull request may contain a link to a file outside the repository, so check where the path really leads.
    const full = realpathSync(join(this.#dirs[side], path));
    if (!full.startsWith(this.#dirs[side] + sep)) throw new Error("That path is outside the repository");
    return readFileSync(full, "utf8");
  }

  /** Lines of Python files that contain the text, as `path:line: code`. */
  search(side: Side, text: string, limit = 40): string[] {
    const root = this.#dirs[side];
    const found: string[] = [];
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".py")) continue;
      const file = join(entry.parentPath, entry.name);
      for (const [i, line] of readFileSync(file, "utf8").split("\n").entries()) {
        if (!line.includes(text)) continue;
        found.push(`${relative(root, file)}:${i + 1}: ${line.trim().slice(0, 200)}`);
        if (found.length === limit) return found;
      }
    }
    return found;
  }

  /** Runs a probe on both versions and returns the evidence. */
  async prove(probe: string, runs = 3): Promise<Receipt> {
    const probeDir = join(this.#work, `probe-${++this.#probes}`);
    mkdirSync(probeDir);
    writeFileSync(join(probeDir, "probe.py"), probe);
    writeFileSync(join(probeDir, "changed.json"), JSON.stringify(this.places));
    // Each repeat has its own hash seed, the same on both sides: set order shows up as unstable, not as a change.
    const repeat = (side: Side) => Promise.all(Array.from({ length: runs }, (_, i) => runProbe(this.#dirs[side], probeDir, i + 1, this.#environment?.image)));
    // allSettled, so no container still uses the folder when it is removed.
    const trace = async () => [...(await traceProbe(this.#dirs.old, probeDir, "old", this.#environment?.image)), ...(await traceProbe(this.#dirs.new, probeDir, "new", this.#environment?.image))];
    const [base, head, reached] = await Promise.allSettled([repeat("old"), repeat("new"), trace()]);
    if (base.status === "rejected") throw base.reason;
    if (head.status === "rejected") throw head.reason;
    if (reached.status === "rejected") throw reached.reason;
    return {
      baseSha: this.baseSha, headSha: this.headSha, probe, verdict: judge(base.value, head.value), base: base.value, head: head.value,
      reached: [...new Set(reached.value)].sort((a, b) => a - b),
    };
  }
}

export async function prove(repo: string, baseRef: string, headRef: string, probe: string, runs = 3): Promise<Receipt> {
  const comparison = new Comparison(repo, baseRef, headRef);
  try {
    await comparison.prepare();
    return await comparison.prove(probe, runs);
  } finally {
    comparison.close();
  }
}
