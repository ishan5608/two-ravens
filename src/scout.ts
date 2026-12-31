import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ModelProvider, ModelRequest } from "@future-agi/omega-core";
import { SCOUT, readTrials } from "./flock.ts";

/**
 * One request to a strong, paid model (Claude Sonnet 5.6 through Lyzr) that writes the most likely breaks as trials. Off unless
 * TWO_RAVENS_SCOUT names the Lyzr agent. TWO_RAVENS_SCOUT_MODEL=haiku says that this agent is the cheaper Haiku 5.5. It only proposes: like all trials, these are run on both versions before anybody
 * believes them. Every request goes to a cost log first, and none is sent beyond the limit (TWO_RAVENS_SCOUT_LIMIT, 10 credits).
 * TWO_RAVENS_SCOUT_COSTS names another log, for a budget of its own.
 */
export const COSTS = join(homedir(), ".cache", "two-ravens", "scout-costs.jsonl");
/**
 * Lyzr credits for each token, and the most that one request has cost, with some room. Read from its dashboard on Dec 31, 2026:
 * ten times the model's list price, plus 0.01 for the request.
 */
const PER_REQUEST = 0.01;
const PRICES = { sonnet: { in: 20 / 1e6, out: 100 / 1e6, most: 1.5 }, haiku: { in: 1 / 1e6, out: 5 / 1e6, most: 0.3 } };
/** Lyzr turns \n inside code into real line breaks, so the reply uses another sign for the backslash. */
const BACKSLASH = "¤";

export interface ScoutSettings { agent: string; key: string; limit: number; costs: string; send: typeof fetch; model?: keyof typeof PRICES }

export const scoutSettings = (env: NodeJS.ProcessEnv = process.env): ScoutSettings | undefined =>
  env.TWO_RAVENS_SCOUT && env.LYZR_API_KEY ? { agent: env.TWO_RAVENS_SCOUT, key: env.LYZR_API_KEY, limit: Number(env.TWO_RAVENS_SCOUT_LIMIT ?? 10), costs: env.TWO_RAVENS_SCOUT_COSTS ?? COSTS, send: fetch, model: env.TWO_RAVENS_SCOUT_MODEL === "haiku" ? "haiku" : "sonnet" } : undefined;

/** Who writes the likeliest breaks for money. Nobody with TWO_RAVENS_JUDGE=only: then the paid model just judges, and the free ones search. */
export const paidScout = (env: NodeJS.ProcessEnv = process.env): ScoutSettings | undefined => (env.TWO_RAVENS_JUDGE === "only" ? undefined : scoutSettings(env));

export const spent = (costs: string): number => (existsSync(costs) ? readFileSync(costs, "utf8").split("\n").filter(Boolean).reduce((sum, line) => sum + (JSON.parse(line) as { usd: number }).usd, 0) : 0);

/** One paid request. The cost is written down whatever happens, and nothing is sent beyond the limit. */
export async function pay(message: string, { agent, key, limit, costs, send, model = "sonnet" }: ScoutSettings, signal?: AbortSignal): Promise<string> {
  const price = PRICES[model];
  if (spent(costs) + price.most > limit) throw new Error(`The paid model has reached its limit of ${limit} credits.`);
  mkdirSync(dirname(costs), { recursive: true });
  const note = (entry: object) => appendFileSync(costs, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
  const late = AbortSignal.timeout(240_000);
  const answer = await send("https://agent-prod.studio.lyzr.ai/v3/inference/chat/", {
    method: "POST", headers: { "x-api-key": key, "Content-Type": "application/json" }, signal: signal ? AbortSignal.any([signal, late]) : late,
    body: JSON.stringify({ user_id: "two-ravens", agent_id: agent, session_id: crypto.randomUUID(), message: `${message}\n\nThis channel damages backslashes. In your whole reply write the sign ${BACKSLASH} wherever a backslash belongs, for example ${BACKSLASH}n for a line break inside a text. It is turned back before anybody reads it.` }),
  }).catch((error: unknown) => { note({ usd: price.most, problem: "no answer" }); throw error; });
  if (!answer.ok) {
    note({ usd: PER_REQUEST, problem: answer.status });
    throw new Error(`The paid model refused (${answer.status}).`);
  }
  const { response = "", prompt_tokens = 0, completion_tokens = 0 } = (await answer.json()) as { response?: string; prompt_tokens?: number; completion_tokens?: number };
  note({ usd: PER_REQUEST + prompt_tokens * price.in + completion_tokens * price.out, in: prompt_tokens, out: completion_tokens });
  const text = response.replaceAll(BACKSLASH, "\\");
  if (process.env.TWO_RAVENS_PROMPTS) writeFileSync(join(process.env.TWO_RAVENS_PROMPTS, `paid-${Date.now()}.txt`), text);
  return text;
}

/**
 * With TWO_RAVENS_JUDGE=1 the same model also matches changes with promises and judges them. Haiku is cheap enough to vote as often as the
 * free models do (six requests for each review). Sonnet gets one vote and no second opinion: two requests. TWO_RAVENS_JUDGE=only leaves
 * the search to the free models.
 */
export const paidJudge = (env: NodeJS.ProcessEnv = process.env): ScoutSettings | undefined => (env.TWO_RAVENS_JUDGE ? scoutSettings(env) : undefined);
export const votesOnce = (settings = paidJudge()): boolean => settings !== undefined && settings.model !== "haiku";
const JUDGES = new Set(["muninn-fit", "muninn-heard", "muninn-judge"]);

/** Sends the judging agents' questions to the paid model, and everything else, or whatever it can't answer, to the free ones. */
export function withJudge<T extends ModelProvider>(free: T, settings = paidJudge()): T {
  if (!settings) return free;
  return { ...free, async generate(request: ModelRequest) {
    if (!JUDGES.has(request.agent?.id ?? "")) return free.generate(request);
    const text = request.messages.map(({ content }) => (typeof content === "string" ? content : content.map((part) => (part.type === "text" ? part.text : "")).join(""))).join("\n\n");
    try {
      return { content: await pay(text, settings, request.signal) };
    } catch (error) {
      if (request.signal?.aborted) throw error;
      return free.generate(request);
    }
  } };
}

export async function scout(material: string, settings: ScoutSettings): Promise<{ name: string; code: string }[]> {
  return readTrials(await pay(`${SCOUT.instructions}\n\n${material}`, settings)).slice(0, 8);
}
