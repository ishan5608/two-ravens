import { homedir } from "node:os";
import { join } from "node:path";
import { createProviderFromModel, modelProviderDeclaration, type ModelProvider, type ModelResponse } from "@future-agi/omega-core";
import { isTemporary } from "./errors.ts";
import { PATIENCE_MS, Traffic, roomFor, nextPacificMidnight, type Lane } from "./traffic.ts";

/** The key that each provider needs. Models without their key are left out. */
const KEYS: Record<string, string> = { google: "GEMINI_API_KEY", groq: "GROQ_API_KEY", mistral: "MISTRAL_API_KEY", openrouter: "OPENROUTER_API_KEY", nvidia: "NVIDIA_API_KEY" };

/**
 * The free models, first choice first, with their limits. The small ones of Google come first on purpose: they answer
 * within seconds, while the bigger free ones are often too busy to answer at all, and here the model only has to propose.
 * Running the code decides. Google doesn't say its daily limits in advance. Groq's were read
 * from its answers on Dec 29, 2026. They only write trials: asked to read a pull
 * request's text, they took notes about the inside of the code for promises. Its Qwen model is missing because it writes only 1,000 tokens a minute.
 * TWO_RAVENS_MODEL replaces the list: one or more names separated by commas.
 */
export const LANES: Lane[] = [
  ...["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"].map((name) => ({ model: `google:${name}`, rpm: 14, tpm: 240_000, largest: 200_000 })),
  { model: "groq:openai/gpt-oss-120b", rpm: 9, tpm: 7800, rpd: 98, tpd: 195_000, largest: 5700, onlyTrials: true, answer: 3200, effort: "medium" },
  { model: "groq:openai/gpt-oss-20b", rpm: 9, tpm: 7800, rpd: 98, tpd: 195_000, largest: 5700, onlyTrials: true, answer: 3200, effort: "low" },
  // Much larger, and on Dec 30, 2026 it answered in 8 to 37 seconds, when four other free models there never said a word.
  { model: "nvidia:nvidia/nemotron-3-ultra-550b-a55b", rpm: 30, tpm: 1_000_000, largest: 100_000 },
  // On Dec 30, 2026 the first two answered most of the time, within one or two minutes. The others were mostly too busy.
  ...["gemini-4-hydrogen", "gemini-3-flash-preview", "gemini-3.8-flash", "gemini-3.7-flash", "gemini-3.6-flash", "gemini-4-helium", "gemini-helium"].map((name) => ({ model: `google:${name}`, rpm: 4, tpm: 240_000, largest: 200_000, strong: true })),
  // Reads a pull request's text as well as Gemini does, but takes most of a minute. NVIDIA names no daily limit, and the
  // number per minute is what others report.
  { model: "nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b", rpm: 30, tpm: 1_000_000, largest: 100_000, effort: "low" },
  // Fifty a day for the whole account. Last, because on Dec 29, 2026 its free models were all too busy to answer.
  ...["z-ai/glm-5.3:free", "prime-intellect/intellect-4:free"].map((name) => ({ model: `openrouter:${name}`, pool: "openrouter", rpm: 18, tpm: 1_000_000, rpd: 49, largest: 150_000 })),
];
const laneOf = (model: string): Lane => LANES.find((lane) => lane.model === model) ?? { model, rpm: 4, tpm: 240_000, largest: 100_000 };
export function lanes(): Lane[] {
  const wanted = process.env.TWO_RAVENS_MODEL?.split(",").map((name) => ({ ...laneOf(name.trim()), onlyTrials: false })) ?? LANES;
  return wanted.filter(({ model }) => { const key = KEYS[model.split(":")[0]]; return !key || process.env[key]; });
}
export const LOGBOOK = process.env.TWO_RAVENS_TRAFFIC ?? join(homedir(), ".cache", "two-ravens", "traffic.json");

/** Small models plan much better when they may think first. It costs seconds, not requests. */
export const EFFORT = { modelSettings: { reasoningEffort: process.env.TWO_RAVENS_EFFORT ?? "high" } };

const SECOND_TRY_MS = 25_000;
/** A strong model often thinks for a minute or two, or never answers. The other one needs time of its own before the review goes on. */
const STRONG_TRY_MS = 75_000;
/** Other questions get a strong model only after this many rounds without an answer: its few requests are for the scout. */
const SPARE_ROUNDS = 4;
const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) return reject(signal.reason);
  const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, ms);
  const stop = () => { clearTimeout(timer); reject(signal.reason); };
  signal.addEventListener("abort", stop, { once: true });
});
/** Code has about 3.3 characters to a token. */
const sizeOf = (request: Parameters<ModelProvider["generate"]>[0]) => Math.ceil(JSON.stringify(request.messages).length / 3.3) + 200;

/** The model ran out of room before it was done. Half an answer is no answer. */
const isCutOff = (response: ModelResponse) => (response.raw as { choices?: { finish_reason?: string }[] } | undefined)?.choices?.[0]?.finish_reason === "length";

/** The questions of a whole flock, spread over all models that the keys allow. */
export function createLadder(say: (line: string) => void = () => {}, traffic = new Traffic(LOGBOOK, lanes()), providerOf: (model: string) => ModelProvider = (model) => createProviderFromModel(model, laneOf(model).strong ? { timeoutMs: 300_000, firstByteTimeoutMs: 280_000, retry: false } : /^nvidia/.test(model) ? { timeoutMs: 180_000, firstByteTimeoutMs: 120_000, retry: false } : { timeoutMs: 100_000, firstByteTimeoutMs: 45_000, retry: false })): ModelProvider & { readonly answered: Record<string, number> } {
  if (traffic.lanes.length === 0) throw new Error("No model can be asked: set GEMINI_API_KEY or GROQ_API_KEY in .env");
  const providers = new Map(traffic.lanes.map(({ model }) => [model, providerOf(model)]));
  const answered: Record<string, number> = {};
  const refusals = new Map<string, number>();
  /** Twice as long with every refusal in a row. */
  const rest = (model: string) => {
    const before = refusals.get(model) ?? 0;
    refusals.set(model, before + 1);
    return 15_000 * 2 ** before;
  };
  const [first] = providers.values();
  return {
    ...modelProviderDeclaration(first),
    id: "two-ravens",
    supports: first.supports,
    answered,
    async generate(request) {
      const tokens = sizeOf(request);
      // The trials of Huginn's flock and of Muninn are run on both versions, so a weaker model can't do harm there.
      const writesTrials = /^(huginn-|muninn-promises$)/.test(request.agent?.id ?? "");
      const scouts = request.agent?.id === "huginn-scout";
      const without = new Set(traffic.lanes.filter(({ onlyTrials, strong }) => (onlyTrials && !writesTrials) || (scouts && !strong)).map(({ model }) => model));
      const spared = scouts ? [] : traffic.lanes.filter(({ strong }) => strong).map(({ model }) => model);
      const others = traffic.lanes.some(({ model, strong, largest }) => !strong && !without.has(model) && tokens <= largest);
      const outer = request.signal ?? new AbortController().signal;
      let last: unknown;
      const began = Date.now();
      let patience = PATIENCE_MS;
      /** Asks one model. Undefined when it refused, or when it isn't worth waiting for one. */
      const attempt = async (signal: AbortSignal, avoid: ReadonlySet<string>, started: (model: string) => void): Promise<{ model: string; response: ModelResponse } | "later" | undefined> => {
        const place = traffic.book(tokens, avoid);
        if (!place) return undefined;
        const { model, id, at } = place;
        if (at - Date.now() > patience) {
          traffic.cancel(model, id);
          return "later";
        }
        const name = model.replace(/^.*[:/]/, "");
        if (at > Date.now()) await pause(at - Date.now(), signal).catch((error: unknown) => { traffic.cancel(model, id); throw error; });
        started(model);
        try {
          const lane = traffic.lanes.find((one) => one.model === model)!;
          const { answer, effort } = lane;
          // Where room is short, less thinking leaves more of it for the answer.
          const response = await providers.get(model)!.generate({ ...request, signal, ...(answer ? { maxOutputTokens: roomFor(lane, tokens) } : {}), ...(effort ? { reasoningEffort: effort } : {}) });
          const { inputTokens = tokens, outputTokens = 0, reasoningTokens = 0, totalTokens } = (response.usage ?? {}) as Record<string, number | undefined>;
          traffic.settle(model, id, totalTokens ?? inputTokens + outputTokens + reasoningTokens);
          if (answer && isCutOff(response)) {
            without.add(model);
            return undefined;
          }
          refusals.delete(model);
          return { model, response };
        } catch (error) {
          if (signal.aborted) throw error;
          last = error;
          const { status, retryAfterMs, message } = error as { status?: number; retryAfterMs?: number; message: string };
          traffic.cancel(model, id); // Refused requests cost nothing.
          if (/PerDay/.test(message)) {
            traffic.close(model, nextPacificMidnight(), "no free requests left today");
            say(`${name} has no free requests left today, using the next model`);
          } else if (status === 429) traffic.close(model, Date.now() + Math.max(retryAfterMs ?? 0, Math.min(rest(model), 480_000)) + 500, "asked to wait");
          else if ([401, 402, 403, 404].includes(status ?? 0) || /no longer available/.test(message)) {
            traffic.close(model, Date.now() + 3_600_000, `can't be used with this key (${status ?? "gone"})`);
            say(`${name} can't be used with this key, using the next model`);
          } else if (isTemporary(error)) {
            traffic.close(model, Date.now() + (/lite|^groq/.test(model) ? 1500 : /^nvidia/.test(model) ? 2 * rest(model) : 300_000), "busy");
            say(`${name} is busy, using the next model`);
          } else without.add(model); // Too large for it, or a form of question that it doesn't take.
          return undefined;
        }
      };
      for (let round = 0; round < 40 && Date.now() - began < 2 * PATIENCE_MS; round++) {
        if (outer.aborted) throw outer.reason;
        patience = others && round < SPARE_ROUNDS ? 60_000 : PATIENCE_MS;
        const avoid = others && round < SPARE_ROUNDS ? new Set([...without, ...spared]) : without;
        const stop = new AbortController();
        const onAbort = () => stop.abort(outer.reason);
        outer.addEventListener("abort", onAbort, { once: true });
        try {
          // A free model sometimes lets a request lie for a minute. After a while another one is asked too, if one is free.
          let asked: ((model: string) => void) | undefined;
          const sent = new Promise<string>((resolve) => { asked = resolve; });
          const one = attempt(stop.signal, avoid, asked!);
          const other = sent.then(async (model) => {
            await pause(scouts ? STRONG_TRY_MS : SECOND_TRY_MS, stop.signal);
            return attempt(stop.signal, new Set([...avoid, model]), () => {});
          });
          other.catch(() => {});
          const result = await Promise.race([one, other.then((answer) => (answer && answer !== "later" ? answer : one), () => one)]);
          if (result === "later" && avoid !== without) { round = SPARE_ROUNDS - 1; continue; }
          if (result === "later") break;
          if (result) {
            answered[result.model] = (answered[result.model] ?? 0) + 1;
            return { ...result.response, metadata: { ...result.response.metadata, model: result.model } };
          }
        } finally {
          stop.abort();
          outer.removeEventListener("abort", onAbort);
        }
        if (traffic.lanes.every(({ model, largest }) => without.has(model) || tokens > largest)) break;
      }
      const usable = new Set(traffic.lanes.filter(({ model, largest }) => !without.has(model) && tokens <= largest).map(({ model }) => model));
      const next = Math.min(...traffic.overview().filter(({ model }) => usable.has(model)).map(({ free }) => free));
      if (next - Date.now() > 60_000 && Number.isFinite(next)) throw new Error(`Every model's daily limit is used up (PerDay). Go on after ${new Date(next).toISOString()}.`);
      throw last ?? new Error(`No model takes a question of about ${tokens.toLocaleString("en")} tokens.`);
    },
  };
}
