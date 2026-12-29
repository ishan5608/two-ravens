import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createProviderFromModel, modelProviderDeclaration, type ModelProvider, type ModelResponse } from "@future-agi/omega-core";
import { isTemporary, isUsedUp } from "./errors.ts";

/**
 * The models to ask, first choice first. Each has its own free daily limit, so a review moves down the list when one is
 * used up or overloaded. The small ones come first on purpose: they answer within seconds, while the bigger free models
 * are often too busy to answer at all, and here the model only has to propose. Running the code decides.
 * TWO_RAVENS_MODEL replaces the list: one or more names separated by commas.
 */
export const LADDER = ["google:gemini-3.5-flash-lite", "google:gemini-3.1-flash-lite", "google:gemini-3-flash-preview", "google:gemini-3.8-flash", "google:gemini-3.6-flash", "google:gemini-4-hydrogen", "google:gemini-helium"];

/** Small models plan much better when they may think first. It costs seconds, not requests. */
export const EFFORT = { modelSettings: { reasoningEffort: process.env.TWO_RAVENS_EFFORT ?? "high" } };

const requestsPerMinute = (model: string) => (model.includes("lite") ? 14 : 4);

const USED_UP = process.env.TWO_RAVENS_QUOTA ?? join(homedir(), ".cache", "two-ravens", "used-up.json");
/** Google's free limits reset at midnight Pacific time. */
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date());

function readUsedUp(): Record<string, string> {
  try {
    return JSON.parse(readFileSync(USED_UP, "utf8")) as Record<string, string>;
  } catch {
    return {};
  }
}

function markUsedUp(model: string): void {
  mkdirSync(dirname(USED_UP), { recursive: true });
  writeFileSync(USED_UP, JSON.stringify({ ...(existsSync(USED_UP) ? readUsedUp() : {}), [model]: today() }));
}

const SECOND_TRY_MS = 25_000;
/** This request failed for a moment. Another one may work. */
class Again extends Error {}
const need = <T>(value: T | undefined): T => { if (value === undefined) throw new Again(); return value; };
const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) return reject(signal.reason);
  const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, ms);
  const stop = () => { clearTimeout(timer); reject(signal.reason); };
  signal.addEventListener("abort", stop, { once: true });
});

interface Rung { model: string; provider: ModelProvider; restUntil: number; gone: boolean; /** When the requests of the last minute started or will start. */ starts: number[] }

/** The limit counts requests per minute, so a whole flock may start at once. */
function nextStart(rung: Rung): number {
  const now = Date.now();
  rung.starts = rung.starts.filter((start) => start > now - 61_000);
  const limit = requestsPerMinute(rung.model);
  return rung.starts.length < limit ? now : rung.starts[rung.starts.length - limit] + 61_000;
}

/** One provider that asks the best model that can answer right now. `onChange` hears which model answered. */
export function createLadder(models = (process.env.TWO_RAVENS_MODEL ?? LADDER.join(",")).split(",").map((name) => name.trim()), say: (line: string) => void = () => {}): ModelProvider & { readonly answered: Record<string, number> } {
  const used = readUsedUp();
  const rungs: Rung[] = models.map((model) => ({
    model, restUntil: 0, gone: used[model] === today(), starts: [],
    provider: createProviderFromModel(model, { timeoutMs: 100_000, firstByteTimeoutMs: 45_000, retry: false }),
  }));
  const answered: Record<string, number> = {};
  const first = rungs[0].provider;
  return {
    ...modelProviderDeclaration(first),
    id: "two-ravens",
    supports: first.supports,
    answered,
    async generate(request) {
      let last: unknown;
      /** One request to the best model that can start now. Undefined when none can. */
      const attempt = async (signal: AbortSignal, avoid?: Rung): Promise<{ rung: Rung; response: ModelResponse } | undefined> => {
        const ready = rungs.filter((rung) => !rung.gone && rung.restUntil <= Date.now());
        const others = ready.filter((rung) => rung !== avoid);
        const pool = others.length > 0 ? others : ready;
        const rung = pool.find((other) => nextStart(other) <= Date.now() + 3000) ?? pool.sort((a, b) => nextStart(a) - nextStart(b))[0];
        if (!rung) return undefined;
        const start = nextStart(rung);
        rung.starts.push(start);
        if (start > Date.now()) await pause(start - Date.now(), signal);
        try {
          return { rung, response: await rung.provider.generate({ ...request, signal }) };
        } catch (error) {
          if (signal.aborted) throw error;
          last = error;
          const text = error instanceof Error ? error.message : String(error);
          const name = rung.model.replace(/^.*:/, "");
          if (/PerDay|no longer available|\b404\b/.test(text)) {
            rung.gone = true;
            if (/PerDay/.test(text)) markUsedUp(rung.model);
            say(`${name} has no free requests left today, using the next model`);
          } else if (isTemporary(error)) {
            const small = rung.model.includes("lite");
            rung.restUntil = Date.now() + (/\b429\b|RESOURCE_EXHAUSTED/.test(text) ? 15_000 : small ? 1_000 : 300_000);
            say(`${name} is busy, using the next model`);
          } else throw error;
          throw new Again();
        }
      };
      for (let round = 0; round < 12; round++) {
        if (rungs.every(({ gone }) => gone)) break;
        const stop = new AbortController();
        const onAbort = () => stop.abort(request.signal?.reason);
        request.signal?.addEventListener("abort", onAbort, { once: true });
        try {
          // A free model sometimes lets a request lie for a minute. Asking again after a while costs one request at most.
          const first = attempt(stop.signal);
          const second = pause(SECOND_TRY_MS, stop.signal).then(() => attempt(stop.signal, rungs.find(({ gone }) => !gone)));
          second.catch(() => {});
          const answer = await Promise.any([first.then(need), second.then(need)]).catch((error: AggregateError) => {
            const real = error.errors.find((one) => !(one instanceof Again));
            if (real) throw real;
            return undefined;
          });
          if (answer) {
            answered[answer.rung.model] = (answered[answer.rung.model] ?? 0) + 1;
            return { ...answer.response, metadata: { ...answer.response.metadata, model: answer.rung.model } };
          }
        } finally {
          stop.abort();
          request.signal?.removeEventListener("abort", onAbort);
        }
        if (request.signal?.aborted) throw request.signal.reason;
        const next = Math.min(...rungs.filter(({ gone }) => !gone).map(({ restUntil }) => restUntil));
        if (next > Date.now()) await pause(Math.min(next - Date.now(), 20_000), request.signal ?? new AbortController().signal);
      }
      const usedUp = rungs.every(({ gone }) => gone) && (last === undefined || isUsedUp(last));
      throw usedUp ? new Error("Every model's daily limit is used up (PerDay). Go on after midnight Pacific time.") : last;
    },
  };
}
