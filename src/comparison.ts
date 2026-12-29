import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { prepareEnvironment, restoreEnvironment, type Environment } from "./environment.ts";
import { IMAGE } from "./sandbox.ts";

export type Side = "old" | "new";

/** One changed place in the code: [first line, number of lines] on each side. */
export interface Place {
  path: string;
  old: [number, number];
  new: [number, number];
}

const MAX_BUFFER = 512 * 1024 * 1024;

function git(repo: string, ...args: string[]): Buffer {
  return execFileSync("git", ["-C", repo, ...args], { maxBuffer: MAX_BUFFER, stdio: ["ignore", "pipe", "pipe"] });
}

function resolveCommit(repo: string, ref: string): string {
  return git(repo, "rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`).toString().trim();
}

const NOT_THE_PROJECT = ["tests/**", "test/**", "testing/**", "test_*.py", "*_test.py", "tests.py", "conftest.py", "benchmarks/**", "docs/**", "examples/**", "setup.py", "noxfile.py"];
const CODE_ONLY = ["--", "*.py", ...NOT_THE_PROJECT.map((pattern) => `:(exclude,glob)**/${pattern}`)];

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
  /** What the pull request changes in documentation and change logs. */
  readonly docs: string;
  /** The message of the newest commit, used when there is no pull request description. */
  readonly message: string;
  /** When the change was made. */
  readonly date: Date;
  readonly #work: string;
  readonly dirs: Record<Side, string>;
  #environment?: Environment;

  /** With `work` the files go there, and what an interrupted review left behind is replaced. */
  constructor(repo: string, baseRef: string, headRef: string, work?: string) {
    this.baseSha = resolveCommit(repo, baseRef);
    this.headSha = resolveCommit(repo, headRef);
    this.date = new Date(git(repo, "log", "-1", "--format=%cI", this.headSha).toString().trim());
    this.message = git(repo, "log", "-1", "--format=%B", this.headSha).toString().trim();
    const diff = (context: number) =>
      git(repo, "-c", "core.quotePath=false", "diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/", `-U${context}`, this.baseSha, this.headSha, ...CODE_ONLY).toString();
    this.diff = diff(8);
    this.places = parsePlaces(diff(0));
    this.docs = git(repo, "-c", "core.quotePath=false", "diff", "--no-ext-diff", "--no-textconv", "-U0", this.baseSha, this.headSha, "--", "*.md", "*.rst", "*.txt", ":(exclude,glob)**/tests/**").toString().split("\n").filter((line) => /^[+](?![+][+])/.test(line)).join("\n").slice(0, 5000);
    if (work) {
      rmSync(work, { recursive: true, force: true });
      mkdirSync(work, { recursive: true });
    }
    this.#work = realpathSync(work ?? mkdtempSync(join(tmpdir(), "two-ravens-")));
    this.dirs = { old: join(this.#work, "old"), new: join(this.#work, "new") };
    try {
      chmodSync(this.#work, 0o755); // the container runs as another user
      for (const [side, sha] of [["old", this.baseSha], ["new", this.headSha]] as const) {
        mkdirSync(this.dirs[side]);
        execFileSync("tar", ["-x", "-C", this.dirs[side]], { input: git(repo, "archive", "--format=tar", sha) });
      }
    } catch (error) {
      this.close();
      throw error;
    }
  }

  /** Finds out what the project needs to run, and installs it. Without this, trials see Python's standard library only. */
  async prepare(say?: (line: string) => void): Promise<Environment> {
    return (this.#environment = await prepareEnvironment(this.dirs, [...new Set(this.places.map(({ path }) => path))], say, this.date));
  }

  /** The same, with what an earlier process of this review found out. */
  async restore(environment: Environment, say?: (line: string) => void): Promise<void> {
    await restoreEnvironment(this.dirs, environment, say);
    this.#environment = environment;
  }

  get image(): string {
    return this.#environment?.image ?? IMAGE;
  }

  /** The Python that has the installed packages. */
  get python(): string {
    return this.#environment?.python ?? "python";
  }

  /** Folders of the repository that imports start from. */
  get roots(): string[] {
    return this.#environment?.roots ?? ["", "src", "lib"];
  }

  close(): void {
    rmSync(this.#work, { recursive: true, force: true });
  }

  read(side: Side, path: string): string {
    // The pull request may contain a link to a file outside the repository, so check where the path really leads.
    const full = realpathSync(join(this.dirs[side], path));
    if (!full.startsWith(this.dirs[side] + sep)) throw new Error("That path is outside the repository");
    return readFileSync(full, "utf8");
  }

  /** Lines of Python files that contain the text, as `path:line: code`. */
  search(side: Side, text: string, limit = 40): string[] {
    const root = this.dirs[side];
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
}
