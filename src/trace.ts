import type { ReviewFolder } from "./steps.ts";
import type { Report } from "./report.ts";

type Env = NodeJS.ProcessEnv;
export interface TraceIds { traceId: string; spanId: string }

/** The top of a review's trace. The steps hang under it, and Future AGI lists only traces that have one. */
export function topSpan({ title, pull, description }: { title: string; pull?: string; description: string }, report: Pick<Report, "headline" | "counts" | "surprises">, { traceId, spanId }: TraceIds, from: number, to: number, project: string) {
  const text = (values: Record<string, string>) => Object.entries(values).map(([key, stringValue]) => ({ key, value: { stringValue } }));
  const nanos = (ms: number) => `${Math.round(ms)}000000`;
  const found = report.surprises.map((one) => `\n- ${one.title}`).join("");
  return { resourceSpans: [{
    resource: { attributes: text({ "service.name": project, project_name: project, project_type: "observe" }) },
    scopeSpans: [{ scope: { name: "two-ravens" }, spans: [{
      traceId, spanId, name: `review ${title}`, kind: 1, startTimeUnixNano: nanos(from), endTimeUnixNano: nanos(to), status: { code: 1 },
      attributes: text({ "fi.span.kind": "CHAIN", "input.value": [pull, description].filter(Boolean).join("\n\n").slice(0, 4000), "output.value": `${report.headline} ${report.counts.inputs} inputs.${found}` }),
    }] }],
  }] };
}

/** Sent once, when the report is there. A review never fails because of it. */
export async function sendTop(folder: ReviewFolder, ids: TraceIds, env: Env = process.env, send: typeof fetch = fetch): Promise<void> {
  const report = folder.saved<{ value: Report }>("report")?.value;
  if (!env.FI_API_KEY || !env.FI_SECRET_KEY || !report || folder.saved("trace")) return;
  await folder.once("trace", async () => {
    const answer = await send(`${env.FI_BASE_URL ?? "https://api.futureagi.com"}/tracer/v1/traces`, {
      method: "POST", headers: { "content-type": "application/json", "x-api-key": env.FI_API_KEY!, "x-secret-key": env.FI_SECRET_KEY! }, signal: AbortSignal.timeout(10_000),
      body: JSON.stringify(topSpan(folder.start, report, ids, folder.events[0]?.t ?? Date.now(), Date.now(), env.FI_PROJECT_NAME ?? "two-ravens")),
    });
    if (!answer.ok) throw new Error(`Future AGI answered ${answer.status}`);
    return ids;
  }).catch(() => {});
}
