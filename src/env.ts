import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Loads .env from the project folder. Variables that are already set win. */
export function loadEnv(): void {
  const file = fileURLToPath(new URL("../.env", import.meta.url));
  if (existsSync(file)) process.loadEnvFile(file);
  if (!process.env.GEMINI_API_KEY && !process.env.GROQ_API_KEY && !process.env.TWO_RAVENS_MODEL) throw new Error("Set GEMINI_API_KEY or GROQ_API_KEY in .env");
}
