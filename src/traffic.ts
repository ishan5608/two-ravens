/**
 * Who may ask which model when. Every free model has limits of its own: requests and tokens a minute, and requests and
 * tokens a day. This keeps one logbook for all of them, shared by all processes on this computer, so that no limit is
 * run into and no allowance lies idle.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { writeWhole } from "./steps.ts";

export interface Lane {
  /** As Omega names it: "provider:model". */
  model: string;
  /** Requests and tokens a minute. */
  rpm: number;
  tpm: number;
  /** Requests and tokens in 24 hours, where the provider says so. Otherwise its refusal tells. */
  rpd?: number;
  tpd?: number;
  /** Models with the same pool share their limits, because the provider counts the whole account. */
  pool?: string;
  /** The largest question it takes, in tokens. */
  largest: number;
  /** It may write trials, which are run anyway. It isn't asked to read or judge. */
  onlyTrials?: boolean;
  /** Thinks long and well, and has few free requests. It's the one that looks for the likeliest breaks. */
  strong?: boolean;
  /** Room for the answer, thinking included. Narrow models count it against their minute when a question arrives. */
  answer?: number;
  /** How long it may think, where that takes room from the answer. */
  effort?: "low" | "medium";
}
/** What is left for the answer to a question of this size. */
export const roomFor = ({ answer = 0, tpm }: Lane, tokens: number) => Math.min(answer, tpm - tokens);
/** One request: when it starts, and its tokens. An estimate at first, the real number afterwards. */
interface Entry { id: string; at: number; tokens: number }
interface Book { entries: Record<string, Entry[]>; closed: Record<string, { until: number; why: string }> }

/** Models that take only small questions get those first. */
const NARROW = 10_000;
const MINUTE = 61_000;
const DAY = 24 * 3_600_000 + 60_000;
/** Longer than this nobody waits for a place: the review pauses and says when to go on. */
export const PATIENCE_MS = 9 * 60_000;
const nap = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Google counts its days from midnight in California. */
export function nextPacificMidnight(now = Date.now()): number {
  const hour = (at: number) => new Intl.DateTimeFormat("en-GB", { timeZone: "America/Los_Angeles", hour: "2-digit", hourCycle: "h23" }).format(at);
  let at = Math.floor(now / 3_600_000) * 3_600_000 + 3_600_000;
  while (hour(at) !== "00") at += 3_600_000;
  return at;
}

export class Traffic {
  readonly lanes: Lane[];
  readonly #file: string;
  readonly #now: () => number;

  constructor(file: string, lanes: Lane[], now: () => number = Date.now) {
    this.#file = file;
    this.lanes = lanes;
    this.#now = now;
    mkdirSync(dirname(file), { recursive: true });
  }

  #read(): Book {
    try {
      const { entries, closed } = JSON.parse(readFileSync(this.#file, "utf8")) as Book;
      return { entries: entries ?? {}, closed: closed ?? {} };
    } catch {
      return { entries: {}, closed: {} };
    }
  }

  /** Reads, changes and writes the logbook while no other process does. */
  #change<T>(work: (book: Book) => T): T {
    const lock = `${this.#file}.lock`;
    for (let tries = 0; ; tries++) {
      try {
        mkdirSync(lock);
        break;
      } catch {
        // Left behind by a killed process: nobody needs it for longer than some milliseconds.
        if (existsSync(lock) && Date.now() - (statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) > 5000) rmSync(lock, { recursive: true, force: true });
        else if (tries > 1000) throw new Error(`The logbook ${this.#file} stays locked`);
        else nap(10);
      }
    }
    try {
      const book = this.#read();
      const old = this.#now() - DAY;
      for (const [model, list] of Object.entries(book.entries)) book.entries[model] = list.filter(({ at }) => at > old);
      for (const [model, { until }] of Object.entries(book.closed)) if (until <= this.#now()) delete book.closed[model];
      const result = work(book);
      writeWhole(this.#file, JSON.stringify(book));
      return result;
    } finally {
      rmSync(lock, { recursive: true, force: true });
    }
  }

  /** The first moment at which a question of this size keeps to all of a model's limits. */
  #opens(lane: Lane, tokens: number, book: Book): number {
    const now = this.#now();
    const list = this.lanes.filter((other) => other.model === lane.model || (lane.pool !== undefined && other.pool === lane.pool)).flatMap(({ model }) => book.entries[model] ?? []).sort((a, b) => a.at - b.at);
    let at = Math.max(now, book.closed[lane.model]?.until ?? 0);
    const rule = (span: number, count: number | undefined, most: number | undefined) => {
      const inside = () => list.filter((one) => one.at > at - span);
      for (let one = inside(); one.length > 0 && ((count !== undefined && one.length >= count) || (most !== undefined && one.reduce((sum, { tokens: used }) => sum + used, tokens) > most)); one = inside()) at = one[0].at + span;
    };
    rule(DAY, lane.rpd, lane.tpd);
    rule(MINUTE, lane.rpm, lane.tpm);
    return at;
  }

  /**
   * Books a place for a question. Among the models that can start right away, the first one that has room for just this
   * size is taken: the narrow ones get all the small questions, and the wide ones stay free for the large ones. When all
   * are busy, it's the one that is free first. Undefined when none takes a question like this at all.
   */
  book(tokens: number, without: ReadonlySet<string> = new Set()): { model: string; id: string; at: number } | undefined {
    return this.#change((book) => {
      const now = this.#now();
      const open = this.lanes.filter(({ model, largest }) => tokens <= largest && !without.has(model)).map((lane, order) => ({ lane, order, at: this.#opens(lane, tokens + roomFor(lane, tokens), book) }));
      if (open.length === 0) return undefined;
      const soon = open.filter(({ at }) => at <= now + 3000);
      const [{ lane, at }] = soon.length > 0 ? soon.sort((a, b) => Number(b.lane.largest < NARROW) - Number(a.lane.largest < NARROW) || a.order - b.order) : open.sort((a, b) => a.at - b.at || a.order - b.order);
      const id = `${process.pid}-${now}-${Math.random().toString(36).slice(2, 8)}`;
      // A place far away is only named, not taken: whoever asks has to decide whether to wait.
      if (at - now < PATIENCE_MS) (book.entries[lane.model] ??= []).push({ id, at, tokens: tokens + roomFor(lane, tokens) });
      return { model: lane.model, id, at };
    });
  }

  /** The question is answered, and cost this much. */
  settle(model: string, id: string, tokens: number): void {
    this.#change((book) => {
      const entry = book.entries[model]?.find((one) => one.id === id);
      if (entry) entry.tokens = tokens;
    });
  }

  /** The question was never sent, so its place is free again. */
  cancel(model: string, id: string): void {
    this.#change((book) => { book.entries[model] = (book.entries[model] ?? []).filter((one) => one.id !== id); });
  }

  /** Nobody asks this model before then. */
  close(model: string, until: number, why: string): void {
    this.#change((book) => { book.closed[model] = { until, why }; });
  }

  /** What each model did in the last 24 hours, and when it can start again. */
  overview(): { model: string; requests: number; tokens: number; rpd?: number; tpd?: number; free: number; why?: string }[] {
    const book = this.#read();
    const now = this.#now();
    return this.lanes.map((lane) => {
      const list = (book.entries[lane.model] ?? []).filter(({ at }) => at > now - DAY);
      const closed = book.closed[lane.model];
      return { model: lane.model, requests: list.length, tokens: list.reduce((sum, { tokens }) => sum + tokens, 0), rpd: lane.rpd, tpd: lane.tpd, free: this.#opens(lane, 0, book), ...(closed && closed.until > now ? { why: closed.why } : {}) };
    });
  }
}
