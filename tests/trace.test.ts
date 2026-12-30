import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ReviewFolder } from "../src/steps.ts";
import { sendTop } from "../src/trace.ts";

const env = { FI_API_KEY: "key", FI_SECRET_KEY: "secret", FI_PROJECT_NAME: "ravens" };
const ids = { traceId: "a".repeat(32), spanId: "b".repeat(16) };
async function finished(): Promise<ReviewFolder> {
  const folder = ReviewFolder.create(mkdtempSync(join(tmpdir(), "ravens-")), { title: "one/two#3", project: "one/two", repo: "", baseSha: "1", headSha: "2", description: "Refactor", decisions: [] }, "one");
  await folder.once("report", async () => ({ headline: "Changes one thing.", counts: { inputs: 7 }, surprises: [{ title: "f(1) raises" }] }));
  return folder;
}
test("a finished review gets the top of its trace, once", async () => {
  const folder = await finished();
  const sent: any[] = [];
  const send = (async (_: string, { body }: { body: string }) => { sent.push(JSON.parse(body)); return new Response("{}"); }) as unknown as typeof fetch;
  await sendTop(folder, ids, env, send);
  await sendTop(folder, ids, env, send);
  assert.equal(sent.length, 1);
  const span = sent[0].resourceSpans[0].scopeSpans[0].spans[0];
  assert.deepEqual([span.traceId, span.spanId, span.parentSpanId, span.name], [ids.traceId, ids.spanId, undefined, "review one/two#3"]);
  assert.match(JSON.stringify(span.attributes), /Changes one thing\. 7 inputs\.\\n- f\(1\) raises/);
});
test("a review doesn't fail when Future AGI is down, and tries again next time", async () => {
  const folder = await finished();
  await sendTop(folder, ids, env, (async () => { throw new Error("offline"); }) as unknown as typeof fetch);
  await sendTop(folder, ids, env, (async () => new Response("", { status: 500 })) as unknown as typeof fetch);
  assert.equal(folder.saved("trace"), undefined);
  await sendTop(folder, ids, {}, (async () => assert.fail("no keys, no request")) as unknown as typeof fetch);
});
