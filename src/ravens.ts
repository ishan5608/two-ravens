import { writeFileSync } from "node:fs";
import { createOmega, type ModelProvider, type OmegaApp, type RunOutput } from "@future-agi/omega-core";
import type { z } from "zod";
import { BIRDS } from "./flock.ts";
import { EFFORT } from "./model.ts";
import { MUNINN } from "./muninn.ts";

/** The trace that an agent's run belongs to. */
export interface TraceParent { traceId: string; spanId: string; sampled: true }

/** An answer can come as text or in parts. */
const textOf = ({ content }: Pick<RunOutput, "content">): string => (typeof content === "string" ? content : content.map((part) => (part.type === "text" ? part.text : "")).join(""));

/** The whole team: Huginn's flock and Muninn's three jobs, as agents of one Omega app. */
export class Ravens {
  readonly #app: OmegaApp;

  constructor(provider: ModelProvider) {
    // Omega lets agents ask each other by default. A trace showed ours doing that: "search the repository", answered "from your
    // own knowledge" by an agent that can't search. Facts come from the material and from running the code, so nobody asks around.
    this.#app = createOmega({ askAgents: false, providers: [provider], agents: [...BIRDS, ...MUNINN].map((agent) => ({ ...agent, model: provider.id, promptCaching: false, tools: [] })) });
  }

  /** One question, answered in text that `read` understands. If it doesn't, the agent is told why and asked once more. */
  async tell<T>(agent: string, input: string, read: (reply: string) => T | undefined, complaint: string, traceParent?: TraceParent): Promise<T> {
    const trace = traceParent ? { traceParent } : {};
    const first = await this.#app.run(agent, { input, ...trace }, EFFORT);
    const answer = read(textOf(first));
    if (answer !== undefined) return answer;
    const history = [{ role: "user" as const, content: input }, { role: "assistant" as const, content: textOf(first) || "(no answer)" }];
    const second = read(textOf(await this.#app.run(agent, { input: complaint, history, ...trace }, EFFORT)));
    if (second === undefined) throw new Error(`${agent} gave no usable answer`);
    return second;
  }

  /** One question to one agent. The answer has the shape of the schema: Omega checks it and asks again if it hasn't. */
  async ask<Schema extends z.ZodType>(agent: string, input: string, output: Schema, traceParent?: TraceParent): Promise<z.infer<Schema>> {
    if (process.env.TWO_RAVENS_PROMPTS) writeFileSync(`${process.env.TWO_RAVENS_PROMPTS}/${agent}-${Date.now()}.txt`, input);
    const { value } = await this.#app.runJson(agent, { input, ...(traceParent ? { traceParent } : {}) }, { output: output as never, maxRepairs: 1, ...EFFORT });
    return value as z.infer<Schema>;
  }
}
