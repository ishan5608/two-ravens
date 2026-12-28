import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelResponse } from "@future-agi/omega-core";
import type { Receipt } from "./comparison.ts";
import type { WordingCheck } from "./wording.ts";

/** What a review needs to start again: exact versions, not branch names, because branches move. */
export interface RunStart {
  title: string;
  repo: string;
  baseSha: string;
  headSha: string;
  description: string;
  model: string;
  /** The project, which decides whose earlier decisions apply. */
  project: string;
  /** The maintainers' decisions as they were at the start, so a resumed review sees the same ones. */
  decisions: string[];
  /** The pull request's link, when there is one. */
  pull?: string;
  /** Identifies the agent's instructions. Saved replies only fit the agent that asked for them. */
  agent: string;
}

type Entry = { type: "model"; response: ModelResponse } | { type: "probe"; number: number; receipt: Receipt } | { type: "wording"; probe: number; title: string; check: WordingCheck };

/**
 * The saved steps of one review. Each model reply and each probe result is on disk before the review goes on.
 *
 * To resume, the agent runs again from the top, but gets its saved replies and results instead of new ones. That
 * rebuilds its whole state, and only what wasn't finished costs a model call or a container.
 */
export class RunLog {
  readonly #file?: string;
  readonly #replies: ModelResponse[] = [];
  readonly #probes = new Map<number, Receipt>();
  readonly #wordings = new Map<string, WordingCheck>();
  #next = 0;

  /** Without a file nothing is saved: used by tests and the blind test. */
  constructor(file?: string) {
    this.#file = file;
    if (!file || !existsSync(file)) return;
    const bytes = readFileSync(file);
    // A stop in the middle of a write leaves half a line. Cut it off, so the next entry starts on a line of its own.
    const end = bytes.lastIndexOf(10) + 1;
    if (end < bytes.length) truncateSync(file, end);
    for (const line of bytes.subarray(0, end).toString("utf8").split("\n")) {
      if (!line) continue;
      const entry = JSON.parse(line) as Entry;
      if (entry.type === "model") this.#replies.push(entry.response);
      else if (entry.type === "wording") this.#wordings.set(`${entry.probe} ${entry.title}`, entry.check);
      else this.#probes.set(entry.number, entry.receipt);
    }
  }

  get saved(): { replies: number; probes: number } {
    return { replies: this.#replies.length, probes: this.#probes.size };
  }

  /** The next saved model reply, or undefined when the review has caught up. */
  nextReply(): ModelResponse | undefined {
    return this.#replies[this.#next] && this.#replies[this.#next++];
  }

  saveReply(response: ModelResponse): void {
    this.#append({ type: "model", response });
  }

  /** A saved result counts only for exactly the same probe. */
  receipt(number: number, code: string): Receipt | undefined {
    const saved = this.#probes.get(number);
    return saved?.probe === code ? saved : undefined;
  }

  saveReceipt(number: number, receipt: Receipt): void {
    this.#append({ type: "probe", number, receipt });
  }

  wording(probe: number, title: string): WordingCheck | undefined {
    return this.#wordings.get(`${probe} ${title}`);
  }

  saveWording(probe: number, title: string, check: WordingCheck): void {
    this.#append({ type: "wording", probe, title, check });
  }

  #append(entry: Entry): void {
    if (!this.#file) return;
    const file = openSync(this.#file, "a");
    try {
      appendFileSync(file, JSON.stringify(entry) + "\n");
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
  }
}

/** One review's folder: how it started, its saved steps, and the report once it's done. */
export class RunFolder {
  readonly path: string;
  readonly start: RunStart;

  private constructor(path: string, start: RunStart) {
    this.path = path;
    this.start = start;
  }

  static create(root: string, start: RunStart): RunFolder {
    const id = `${new Date().toISOString().replace(/[:.]/g, "-")}-${start.headSha.slice(0, 7)}`;
    const path = join(root, id);
    mkdirSync(path, { recursive: true });
    writeWhole(join(path, "start.json"), JSON.stringify(start, null, 2));
    return new RunFolder(path, start);
  }

  /** Opens a run by its id, or the newest one that has no report yet. */
  static open(root: string, id?: string, finished = false): RunFolder {
    const all = existsSync(root) ? readdirSync(root).filter((name) => existsSync(join(root, name, "start.json"))).sort() : [];
    const name = id ?? all.filter((other) => existsSync(join(root, other, "report.md")) === finished).at(-1);
    if (!name) throw new Error(finished ? "No finished review" : "No unfinished review to resume");
    if (!all.includes(name)) throw new Error(`No review "${name}" in ${root}`);
    return new RunFolder(join(root, name), JSON.parse(readFileSync(join(root, name, "start.json"), "utf8")) as RunStart);
  }

  get id(): string {
    return this.path.split(/[\\/]/).at(-1)!;
  }

  get result(): unknown {
    return JSON.parse(readFileSync(join(this.path, "result.json"), "utf8"));
  }

  get report(): string | undefined {
    const file = join(this.path, "report.md");
    return existsSync(file) ? readFileSync(file, "utf8") : undefined;
  }

  openLog(): RunLog {
    return new RunLog(join(this.path, "steps.jsonl"));
  }

  finish(result: unknown, report: string): void {
    writeWhole(join(this.path, "result.json"), JSON.stringify(result, null, 2));
    writeWhole(join(this.path, "report.md"), report);
  }

  /** Two processes on one run would mix their steps. A lock left by a killed process doesn't count. */
  lock(): () => void {
    const file = join(this.path, "lock");
    if (existsSync(file) && isRunning(Number(readFileSync(file, "utf8")))) throw new Error(`This review is still running (process ${readFileSync(file, "utf8")})`);
    rmSync(file, { force: true });
    writeFileSync(file, String(process.pid), { flag: "wx" });
    return () => rmSync(file, { force: true });
  }
}

function isRunning(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Writes beside the file and renames, so a stop never leaves half a file. */
function writeWhole(file: string, text: string): void {
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
}
