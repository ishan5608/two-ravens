import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { postComment } from "../src/github.ts";
import { ReviewFolder } from "../src/steps.ts";
import { futureAgiChecker } from "../src/wording.ts";

const root = mkdtempSync(join(tmpdir(), "two-ravens-server-"));
const PORT = 41_000 + Math.floor(Math.random() * 9000);
let server: ChildProcess;
before(async () => {
  ReviewFolder.create(root, { title: "o/r#1", project: "o/r", repo: "/r", baseSha: "a", headSha: "b", description: "d", decisions: [] }, "one").emit("say", { text: "hello" });
  server = spawn(process.execPath, [fileURLToPath(new URL("../src/server.ts", import.meta.url))], { env: { ...process.env, TWO_RAVENS_RUNS: root, PORT: String(PORT), GEMINI_API_KEY: "test" }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((resolve) => server.stdout!.once("data", resolve));
});
after(() => {
  server.kill();
  rmSync(root, { recursive: true, force: true });
});
const ask = (method: string, path: string, headers: Record<string, string> = {}, body = ""): Promise<{ status: number; text: string; headers: IncomingHttpHeaders }> => new Promise((resolve, reject) => {
  const call = request({ host: "127.0.0.1", port: PORT, method, path, headers: { host: `localhost:${PORT}`, ...headers } }, (response) => {
    let text = "";
    response.on("data", (chunk) => { text += chunk; if (path.endsWith("/events") && text.includes("hello")) call.destroy(); });
    response.on("close", () => resolve({ status: response.statusCode!, text, headers: response.headers }));
  });
  call.on("error", (error) => (error.message.includes("socket hang up") ? undefined : reject(error)));
  call.end(body);
});
const own = () => ({ origin: `http://localhost:${PORT}` });

test("without any key the page still opens, and only a new check asks for one", async () => {
  const port = PORT + 1;
  const bare = spawn(process.execPath, [fileURLToPath(new URL("../src/server.ts", import.meta.url))], { env: { ...process.env, TWO_RAVENS_RUNS: root, PORT: String(port), GEMINI_API_KEY: "", GROQ_API_KEY: "", NVIDIA_API_KEY: "", TWO_RAVENS_MODEL: "" }, stdio: ["ignore", "pipe", "inherit"] });
  try {
    await new Promise((resolve) => bare.stdout!.once("data", resolve));
    assert.equal((await fetch(`http://localhost:${port}/replays/example.json`)).status, 200);
    const answer = await fetch(`http://localhost:${port}/api/reviews`, { method: "POST", headers: { origin: `http://localhost:${port}` }, body: '{"link":"https://github.com/o/r/pull/1"}' });
    assert.deepEqual([answer.status, /needs a free Gemini key/.test(await answer.text())], [400, true]);
  } finally {
    bare.kill();
  }
});
test("shows the page and the reviews", async () => {
  assert.match((await ask("GET", "/")).text, /<title>Two Ravens<\/title>/);
  assert.equal(JSON.parse((await ask("GET", "/api/reviews")).text)[0].id, "one");
  assert.match((await ask("GET", "/api/reviews/one/events")).text, /event: start[\s\S]*hello/);
});
test("serves nothing outside its folder", async () => {
  for (const path of ["/../package.json", "/%2e%2e/.env", "/..%2f.env", "/api/reviews/..%2f..%2f/events"]) assert.notEqual((await ask("GET", path)).status, 200, path);
});
test("another website can't start, stop or post anything", async () => {
  assert.equal((await ask("POST", "/api/reviews/one/decide", { origin: "https://evil.example" }, "{}")).status, 403);
  assert.equal((await ask("POST", "/api/reviews/one/kill")).status, 403);
  assert.equal((await ask("GET", "/api/reviews", { host: "evil.example" })).status, 403);
});
test("says in plain words what can't be done", async () => {
  assert.match((await ask("POST", "/api/reviews", own(), '{"link": "https://example.com"}')).text, /isn't a link to a GitHub pull request/);
  assert.match((await ask("POST", "/api/reviews/one/kill", own())).text, /Nothing is running/);
  assert.match((await ask("POST", "/api/reviews/one/decide", own(), '{"comment":[],"intended":[]}')).text, /isn't finished/);
});

/** A stand-in for an outside service: gives its answers in order and keeps what it was sent. */
async function service(answers: [number, unknown][]) {
  const sent: { method: string; body: string }[] = [];
  const stand = createServer((incoming, response) => {
    let body = "";
    incoming.on("data", (chunk) => (body += chunk));
    incoming.on("end", () => { sent.push({ method: incoming.method!, body }); const [status, value] = answers.shift()!; response.writeHead(status).end(JSON.stringify(value)); });
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => stand.once("listening", resolve));
  return { url: `http://127.0.0.1:${(stand.address() as AddressInfo).port}`, sent, close: () => stand.close() };
}
test("a comment is posted once, even if the process died right after posting", async () => {
  process.env.GITHUB_TOKEN = "test";
  const pull = { owner: "o", repo: "r", number: 1 };
  const github = await service([[200, []], [201, { html_url: "link" }], [200, [{ body: "x\n<!-- two-ravens: review-1 -->", html_url: "link" }]]]);
  assert.equal(await postComment(pull, "x", "review-1", github.url), "link");
  assert.equal(await postComment(pull, "x", "review-1", github.url), "link");
  assert.deepEqual(github.sent.map(({ method }) => method), ["GET", "POST", "GET"]);
  github.close();
});
test("reads Future AGI's answer, and never takes an error for a pass", async () => {
  const agi = await service([[200, { result: [{ evaluations: [{ output: "Failed", reason: "no" }] }] }], [401, {}], [401, {}], [200, { result: [] }], [200, { result: [{ evaluations: [{ output: "Passed" }] }] }]]);
  const check = futureAgiChecker({ FI_API_KEY: "k", FI_SECRET_KEY: "s", FI_BASE_URL: agi.url })!;
  assert.deepEqual(await check("t", "e"), { passed: false, reason: "no" });
  assert.deepEqual(await check("t", "e"), { reason: "Future AGI answered 401" });
  assert.equal((await check("t", "e")).passed, true);
  agi.close();
  assert.equal(futureAgiChecker({}), undefined);
});
