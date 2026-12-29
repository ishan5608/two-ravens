import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { IMAGE, isolation } from "./sandbox.ts";

const READER = fileURLToPath(new URL("../sandbox/dependencies.py", import.meta.url));

export interface Environment {
  image: string;
  /** Something the review can't be sure of, to show in the report. */
  note?: string;
}

export function docker(args: string[], timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("docker", args, { timeout, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => (error ? reject(new Error(stderr.trim() || error.message)) : resolve(stdout)));
  });
}

/** Runs docker and hands over its output line by line, while it still runs. */
export function dockerLines(args: string[], timeout: number, onLine: (line: string) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, { stdio: ["ignore", "pipe", "pipe"], timeout, killSignal: "SIGKILL" });
    let rest = "";
    let errors = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      const lines = (rest + text).split("\n");
      rest = lines.pop()!;
      lines.forEach(onLine);
    });
    child.stderr.setEncoding("utf8").on("data", (text: string) => (errors = (errors + text).slice(-4000)));
    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (rest) onLine(rest);
      if (code === 0) resolve();
      else reject(new Error(errors.trim() || (signal ? `docker was stopped by ${signal}` : `docker ended with code ${code}`)));
    });
  });
}

/** Keeps plain requirements only. The text comes from the pull request, so no options, links or paths reach pip. */
export function safeRequirements(lines: string[]): string[] {
  for (const line of lines) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\s*(\[[A-Za-z0-9._,\s-]*\])?\s*[^@\r\n\\]*$/.test(line) || /\s--?[a-z]/i.test(line)) throw new Error(`Two Ravens can't install this dependency: ${line.slice(0, 100)}`);
  }
  return [...new Set(lines.map((line) => line.trim()))].sort();
}

/**
 * An image with the project's declared dependencies. Both versions run in the same one, so a difference comes from
 * the project's own code. Only ready-made wheels are installed: building a package would run its code with network access.
 */
export async function prepareEnvironment(sourceDir: string, say: (line: string) => void = () => {}): Promise<Environment> {
  const found = JSON.parse(await docker(["run", "--rm", ...isolation, "--mount", `type=bind,src=${sourceDir},dst=/repo,readonly`, "--mount", `type=bind,src=${READER},dst=/read.py,readonly`, IMAGE, "python", "-I", "/read.py"], 60_000)) as { dependencies: string[]; unknown: string | null };
  if (found.unknown) return { image: IMAGE, note: found.unknown };
  const requirements = safeRequirements(found.dependencies);
  if (requirements.length === 0) return { image: IMAGE };
  const tag = `two-ravens-env:${createHash("sha256").update(JSON.stringify([IMAGE, requirements])).digest("hex").slice(0, 16)}`;
  if (await docker(["image", "inspect", tag], 30_000).then(() => true, () => false)) return { image: tag };

  say(`Installing the project's dependencies: ${requirements.join(", ").slice(0, 200)}`);
  const folder = mkdtempSync(join(tmpdir(), "two-ravens-env-"));
  try {
    writeFileSync(join(folder, "requirements.txt"), requirements.join("\n") + "\n");
    writeFileSync(join(folder, "Dockerfile"), `FROM ${IMAGE}\nCOPY requirements.txt /requirements.txt\nRUN pip install --no-cache-dir --disable-pip-version-check --only-binary :all: -r /requirements.txt\n`);
    await docker(["build", "-q", "-t", tag, folder], 300_000);
    return { image: tag };
  } catch (error) {
    const reason = String(error).split("\n").filter((line) => /ERROR: /.test(line)).at(-1)?.replace(/^.*ERROR: /, "") ?? String(error);
    throw new Error(`The project's dependencies can't be installed from ready-made wheels: ${reason.slice(0, 300)}`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
