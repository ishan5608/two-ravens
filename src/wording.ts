import type { Receipt } from "./comparison.ts";
import { describe } from "./verdict.ts";

export interface WordingCheck {
  /** Undefined when there was no answer. That is never treated as a pass. */
  passed?: boolean;
  reason: string;
}
export type WordingChecker = (title: string, receipt: Receipt) => Promise<WordingCheck>;

const short = (text: string) => (text.length > 3000 ? `${text.slice(0, 3000)} [cut]` : text);

/** Future AGI's groundedness eval: does the evidence support the agent's sentence about it? Undefined without keys. */
export function futureAgiChecker(env: NodeJS.ProcessEnv = process.env): WordingChecker | undefined {
  const { FI_API_KEY: key, FI_SECRET_KEY: secret } = env;
  if (!key || !secret) return undefined;
  const url = `${env.FI_BASE_URL ?? "https://api.futureagi.com"}/sdk/api/v1/new-eval/`;
  return async (title, receipt) => {
    const context = `A probe ran on the old and the new version of the code.\n\nProbe:\n${short(receipt.probe)}\n\nOld version: ${short(describe(receipt.base[0]))}\nNew version: ${short(describe(receipt.head[0]))}`;
    let reason = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", "x-api-key": key, "x-secret-key": secret },
          body: JSON.stringify({ eval_name: "groundedness", model: env.FI_EVAL_MODEL ?? "turing_flash", inputs: { input: "What changes for callers?", output: title, context } }),
          signal: AbortSignal.timeout(30_000),
        });
        if (!response.ok) {
          reason = `Future AGI answered ${response.status}`;
          continue;
        }
        const answer = ((await response.json()) as { result?: { evaluations?: { output?: unknown; reason?: string }[] }[] }).result?.[0]?.evaluations?.[0];
        if (answer?.output === "Passed" || answer?.output === "Failed") return { passed: answer.output === "Passed", reason: answer.reason ?? "" };
        reason = "Future AGI gave no score";
      } catch (error) {
        reason = `Future AGI didn't answer: ${error instanceof Error ? error.name : "unknown error"}`;
      }
    }
    return { reason };
  };
}
