import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Everything a review needs to start again: exact versions, not branch names, because branches move. */
export interface ReviewStart {
  title: string;
  /** Decides whose earlier decisions apply: owner/name, or a local path. */
  project: string;
  /** The pull request's link, when there is one. */
  pull?: string;
  repo: string;
  baseSha: string;
  headSha: string;
  /** The pull request's own words. */
  description: string;
  author?: string;
  /** The maintainers' decisions as they were at the start, so a resumed review sees the same ones. */
  decisions: string[];
}

/** Something that happened, for the screen. `t` is milliseconds since 1970. */
export interface ReviewEvent { t: number; type: string; [key: string]: unknown }

/** Writes beside the file and renames, so a stop never leaves half a file. */
export function writeWhole(file: string, text: string): void {
  const handle = openSync(`${file}.tmp`, "w");
  try {
    writeFileSync(handle, text);
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  renameSync(`${file}.tmp`, file);
}

const read = <T>(file: string): T => JSON.parse(readFileSync(file, "utf8")) as T;

/**
 * One review's folder. Each finished step is a file of its own, on disk before the next one starts. A review that was
 * stopped runs again from the top, and every step whose file exists is read back instead of done again.
 */
export class ReviewFolder {
  readonly path: string;
  readonly start: ReviewStart;
  readonly #listeners = new Set<(event: ReviewEvent) => void>();

  private constructor(path: string, start: ReviewStart) {
    this.path = path;
    this.start = start;
    mkdirSync(join(path, "steps"), { recursive: true });
  }

  static create(root: string, start: ReviewStart, name?: string): ReviewFolder {
    const id = name ?? `${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}-${start.headSha.slice(0, 7)}`;
    const path = join(root, id);
    mkdirSync(path, { recursive: true });
    writeWhole(join(path, "start.json"), JSON.stringify(start, null, 2));
    return new ReviewFolder(path, start);
  }

  static ids(root: string): string[] {
    return existsSync(root) ? readdirSync(root).filter((name) => existsSync(join(root, name, "start.json"))).sort() : [];
  }

  static open(root: string, id: string): ReviewFolder {
    if (!ReviewFolder.ids(root).includes(id)) throw new Error(`No review "${id}" in ${root}`);
    return new ReviewFolder(join(root, id), read(join(root, id, "start.json")));
  }

  /** The newest review that has no report yet. */
  static unfinished(root: string): ReviewFolder {
    const id = ReviewFolder.ids(root).filter((name) => !existsSync(join(root, name, "steps", "report.json"))).at(-1);
    if (!id) throw new Error("No unfinished review to resume");
    return ReviewFolder.open(root, id);
  }

  get id(): string {
    return this.path.split(/[\\/]/).at(-1)!;
  }

  /** The names of the finished steps. */
  get finished(): string[] {
    return readdirSync(join(this.path, "steps")).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5));
  }

  saved<T>(step: string): T | undefined {
    const file = join(this.path, "steps", `${step}.json`);
    return existsSync(file) ? read<T>(file) : undefined;
  }

  save(step: string, value: unknown): void {
    writeWhole(join(this.path, "steps", `${step}.json`), JSON.stringify(value));
  }

  forget(step: string): void {
    rmSync(join(this.path, "steps", `${step}.json`), { force: true });
  }

  /** Does the work once. After a stop, a finished step is read back instead. */
  async once<T>(step: string, work: () => Promise<T>): Promise<T> {
    const known = this.saved<{ value: T }>(step);
    if (known) {
      this.emit("step", { step, state: "kept" });
      return known.value;
    }
    this.emit("step", { step, state: "started" });
    const value = await work();
    this.save(step, { value });
    this.emit("step", { step, state: "saved" });
    return value;
  }

  emit(type: string, data: Record<string, unknown> = {}): void {
    const event: ReviewEvent = { t: Date.now(), type, ...data };
    appendFileSync(join(this.path, "events.jsonl"), JSON.stringify(event) + "\n");
    for (const listener of this.#listeners) listener(event);
  }

  onEvent(listener: (event: ReviewEvent) => void): void {
    this.#listeners.add(listener);
  }

  get events(): ReviewEvent[] {
    const file = join(this.path, "events.jsonl");
    if (!existsSync(file)) return [];
    // A stop in the middle of a write leaves half a line. It is skipped: events are for the screen, not for the state.
    return readFileSync(file, "utf8").split("\n").flatMap((line) => {
      try {
        return line ? [JSON.parse(line) as ReviewEvent] : [];
      } catch {
        return [];
      }
    });
  }

  /** The process that works on this review right now, if it's alive. */
  get worker(): number | undefined {
    const file = join(this.path, "worker");
    const pid = existsSync(file) ? Number(readFileSync(file, "utf8")) : 0;
    return pid && isRunning(pid) ? pid : undefined;
  }

  /** Two processes on one review would mix their steps. A lock left by a killed process doesn't count. */
  lock(): () => void {
    const other = this.worker;
    if (other && other !== process.pid) throw new Error(`This review is still running (process ${other})`);
    const file = join(this.path, "worker");
    writeWhole(file, String(process.pid));
    return () => rmSync(file, { force: true });
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
