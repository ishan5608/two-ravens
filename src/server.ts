/** The screen: a small local web server. Each review runs in a process of its own, so it can really be killed. */
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RUNS, startFromLink } from "./cli.ts";
import { needKey, readEnv } from "./env.ts";
import { explain } from "./errors.ts";
import type { Report } from "./report.ts";
import type { MaintainerAnswer } from "./review.ts";
import { ReviewFolder } from "./steps.ts";

const WEB = fileURLToPath(new URL("../web/", import.meta.url));
const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url));
const PORT = Number(process.env.PORT ?? 4177);
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".json": "application/json; charset=utf-8" };

/** Starts the work on a review in a new process. It keeps running when this server stops. */
function startWorker(folder: ReviewFolder, answer?: MaintainerAnswer): void {
  const log = openSync(join(folder.path, "worker.log"), "a");
  const child = spawn(process.execPath, [CLI, "worker", folder.id, ...(answer ? [JSON.stringify(answer)] : [])], { detached: true, stdio: ["ignore", log, log] });
  child.unref();
  closeSync(log);
}

function summary(id: string) {
  const folder = ReviewFolder.open(RUNS, id);
  const report = folder.saved<{ value: Report }>("report")?.value;
  return { id, title: folder.start.title, headline: report?.headline, mood: report?.mood, running: folder.worker !== undefined };
}

/** Sends what happened so far, then every new line of the file as it's written. */
function stream(folder: ReviewFolder, request: IncomingMessage, response: ServerResponse): void {
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
  const file = join(folder.path, "events.jsonl");
  let position = 0;
  let rest = "";
  let alive: number | undefined | null = null;
  const look = () => {
    if (existsSync(file) && statSync(file).size > position) {
      const handle = openSync(file, "r");
      const bytes = Buffer.alloc(statSync(file).size - position);
      position += readSync(handle, bytes, 0, bytes.length, position);
      closeSync(handle);
      const lines = (rest + bytes.toString("utf8")).split("\n");
      rest = lines.pop()!;
      for (const line of lines) if (line) response.write(`data: ${line}\n\n`);
    }
    // A killed process can't say goodbye, so the server looks whether it's still there.
    if (folder.worker !== alive) {
      alive = folder.worker;
      response.write(`event: process\ndata: ${JSON.stringify({ pid: alive ?? null, finished: folder.finished, waiting: Boolean(folder.saved("report")) && !folder.saved("comment") })}\n\n`);
    }
  };
  response.write(`event: start\ndata: ${JSON.stringify({ id: folder.id, ...folder.start, decided: Boolean(folder.saved("comment")) })}\n\n`);
  look();
  const timer = setInterval(look, 80);
  request.on("close", () => clearInterval(timer));
}

async function body(request: IncomingMessage): Promise<any> {
  let text = "";
  for await (const chunk of request) {
    text += chunk;
    if (text.length > 100_000) throw new Error("That request is too large.");
  }
  return text ? JSON.parse(text) : {};
}

async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const send = (status: number, value: unknown): void => void response.writeHead(status, { "content-type": TYPES[".json"], "cache-control": "no-store" }).end(JSON.stringify(value));
  // Only this computer's own pages may ask: another website open in the same browser must not start or post anything.
  const host = request.headers.host ?? "";
  if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) return send(403, { error: "Open this on localhost." });
  const url = new URL(request.url ?? "/", `http://${host}`);
  if (request.method === "POST" && request.headers.origin !== `http://${host}`) return send(403, { error: "This request came from another website." });
  const [, api, reviews, id, action] = url.pathname.split("/");
  if (api !== "api") {
    const path = url.pathname === "/" ? "/index.html" : url.pathname;
    const file = join(WEB, path);
    if (request.method !== "GET" || !file.startsWith(WEB) || !existsSync(file) || !TYPES[extname(file)]) return send(404, { error: "Not found" });
    response.writeHead(200, { "content-type": TYPES[extname(file)], "cache-control": "no-cache" }).end(readFileSync(file));
    return;
  }
  if (reviews !== "reviews") return send(404, { error: "Not found" });
  if (!id && request.method === "GET") return send(200, ReviewFolder.ids(RUNS).slice(-30).reverse().map(summary));
  if (!id && request.method === "POST") {
    needKey();
    const folder = await startFromLink(String((await body(request)).link ?? ""));
    startWorker(folder);
    return send(201, { id: folder.id });
  }
  const folder = ReviewFolder.open(RUNS, id);
  if (action === "events" && request.method === "GET") return stream(folder, request, response);
  if (request.method !== "POST") return send(404, { error: "Not found" });
  if (action === "kill") {
    const pid = folder.worker;
    if (!pid) return send(409, { error: "Nothing is running." });
    // SIGKILL to the whole group: no goodbye, no clean-up, the same as pulling the plug.
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      process.kill(pid, "SIGKILL");
    }
    return send(200, { killed: pid });
  }
  if (action === "resume" || action === "decide") {
    if (folder.worker) return send(409, { error: "This review is already running." });
    const answer = action === "decide" ? ((await body(request)) as MaintainerAnswer) : undefined;
    if (action === "decide" && !folder.saved("report")) return send(409, { error: "This review isn't finished yet." });
    if (answer?.text !== undefined && (typeof answer.text !== "string" || answer.text.length > 30_000)) return send(400, { error: "The comment is too long. At most 30,000 characters fit." });
    startWorker(folder, answer && { ...(answer.text ? { text: answer.text } : {}), comment: answer.comment.map(Number), intended: answer.intended.map(({ id: number, reason }) => ({ id: Number(number), reason: String(reason ?? "").slice(0, 500) })), post: answer.post === true });
    return send(202, { started: true });
  }
  return send(404, { error: "Not found" });
}

readEnv();
createServer((request, response) => {
  handle(request, response).catch((error: unknown) => {
    if (!response.headersSent) response.writeHead(400, { "content-type": TYPES[".json"] }).end(JSON.stringify({ error: explain(error) }));
    else response.end();
  });
}).listen(PORT, "127.0.0.1", () => console.log(`Two Ravens: http://localhost:${PORT}`));
