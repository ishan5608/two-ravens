export interface WordingCheck {
  /** Undefined when there was no answer. That is never treated as a pass. */
  passed?: boolean;
  reason: string;
}
/** Does the evidence support the sentence? */
export type WordingChecker = (sentence: string, evidence: string) => Promise<WordingCheck>;

const short = (text: string) => (text.length > 6000 ? `${text.slice(0, 6000)} [cut]` : text);

/** Future AGI's groundedness eval. Undefined without keys. */
export function futureAgiChecker(env: NodeJS.ProcessEnv = process.env): WordingChecker | undefined {
  const { FI_API_KEY: key, FI_SECRET_KEY: secret } = env;
  if (!key || !secret) return undefined;
  const url = `${env.FI_BASE_URL ?? "https://api.futureagi.com"}/sdk/api/v1/new-eval/`;
  return async (sentence, evidence) => {
    let reason = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", "x-api-key": key, "x-secret-key": secret },
          body: JSON.stringify({ eval_name: "groundedness", model: env.FI_EVAL_MODEL ?? "turing_flash", inputs: { input: "What changes for callers?", output: sentence, context: short(evidence) } }),
          signal: AbortSignal.timeout(25_000),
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
