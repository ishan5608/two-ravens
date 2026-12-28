import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { Outcome } from "./verdict.ts";

export const IMAGE = process.env.TWO_RAVENS_IMAGE ?? "python:3.11-slim";
const HARNESS = fileURLToPath(new URL("../sandbox/harness.py", import.meta.url));
const PROBE_SECONDS = 10;
const CONTAINER_MS = 60_000;

/** No network, no secrets, no writable disk, no privileges. */
export const isolation = [
  "--network", "none", "--read-only", "--tmpfs", "/tmp:size=64m",
  "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", "65534:65534",
  "--pids-limit", "64", "--memory", "512m", "--memory-swap", "512m", "--cpus", "1",
];

/** Runs one probe once and returns what it observed. */
export async function runProbe(sourceDir: string, probeDir: string, seed: number, image = IMAGE): Promise<Outcome> {
  const { exitCode, result } = await runHarness(sourceDir, probeDir, seed, image);
  if (exitCode === 124) return { kind: "timeout" };
  return exitCode === 0 && result !== undefined ? (result as Outcome) : { kind: "crashed", exitCode };
}

/** Runs one probe once and returns the indexes of the changed places it ran. */
export async function traceProbe(sourceDir: string, probeDir: string, side: "old" | "new", image = IMAGE): Promise<number[]> {
  const { result } = await runHarness(sourceDir, probeDir, 1, image, side);
  return Array.isArray(result) ? (result as number[]) : [];
}

/** A fresh container without network, secrets or a writable disk. */
function runHarness(sourceDir: string, probeDir: string, seed: number, image: string, trace?: string): Promise<{ exitCode: number; result?: unknown }> {
  const name = `two-ravens-${randomBytes(6).toString("hex")}`;
  const mark = `two-ravens:${randomBytes(12).toString("hex")}:`;
  const args = [
    "run", "--rm", "--name", name, ...isolation,
    "--mount", `type=bind,src=${sourceDir},dst=/repo,readonly`,
    "--mount", `type=bind,src=${probeDir},dst=/probe,readonly`,
    "--mount", `type=bind,src=${HARNESS},dst=/harness.py,readonly`,
    "-e", `TWO_RAVENS_MARK=${mark}`, "-e", `PYTHONHASHSEED=${seed}`, "-e", "PYTHONDONTWRITEBYTECODE=1",
    ...(trace ? ["-e", `TWO_RAVENS_TRACE=${trace}`] : []),
    "-w", "/tmp", image,
    "timeout", "-k", "2", String(PROBE_SECONDS), "python", "/harness.py",
  ];
  return new Promise((resolve, reject) => {
    execFile("docker", args, { timeout: CONTAINER_MS, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error && typeof error.code !== "number") {
        // Docker itself failed or hung. That must never look like something the code did.
        execFile("docker", ["rm", "-f", name], () => reject(new Error(`Sandbox failed: ${error.message}`)));
        return;
      }
      const exitCode = error ? Number(error.code) : 0;
      if (exitCode >= 125 && exitCode <= 127) return reject(new Error(`Sandbox failed: ${stderr.trim()}`));
      const line = stdout.split("\n").find((text) => text.startsWith(mark));
      resolve({ exitCode, result: line ? JSON.parse(line.slice(mark.length)) : undefined });
    });
  });
}
