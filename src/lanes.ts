/** Which models are free right now, and what each did in the last 24 hours: npm run traffic */
import { envOrQuit } from "./env.ts";
import { LOGBOOK, lanes } from "./model.ts";
import { Traffic } from "./traffic.ts";

envOrQuit();
for (const { model, requests, tokens, rpd, tpd, free, why } of new Traffic(LOGBOOK, lanes()).overview()) {
  const wait = free - Date.now();
  const when = wait <= 0 ? "free now" : `free at ${new Date(free).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}${why ? ` (${why})` : ""}`;
  console.log(`${model.padEnd(34)} ${String(requests).padStart(4)}${rpd ? ` of ${rpd}` : ""} requests, ${tokens.toLocaleString("en")}${tpd ? ` of ${tpd.toLocaleString("en")}` : ""} tokens, ${when}`);
}
