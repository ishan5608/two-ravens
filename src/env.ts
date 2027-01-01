import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const KEYS = ["GEMINI_API_KEY", "NVIDIA_API_KEY", "GROQ_API_KEY"];

/** Loads .env from the project folder. Variables that are already set win. */
export function readEnv(): void {
  const file = fileURLToPath(new URL("../.env", import.meta.url));
  if (existsSync(file)) process.loadEnvFile(file);
}

/** Without a key no agent can be asked. Looking at finished checks needs none. */
export function needKey(): void {
  if (!process.env.TWO_RAVENS_MODEL && KEYS.every((name) => !process.env[name])) throw new Error("A new check needs a free Gemini key. Run scripts/set-key.sh, then start again. The finished check works without one.");
}

export function loadEnv(): void {
  readEnv();
  needKey();
}

/** The same for small commands: one plain sentence in place of a stack trace. */
export function envOrQuit(): void {
  try {
    loadEnv();
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
