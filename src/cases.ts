import { readFileSync } from "node:fs";
import { prove, type Receipt } from "./comparison.ts";
import { describe, type Verdict } from "./verdict.ts";

interface Case { id: string; commit: string; probe: string; expect: Verdict; why: string }

const repo = process.env.TWO_RAVENS_TARGET;
if (!repo) throw new Error("Set TWO_RAVENS_TARGET to a clone of ishan5608/boltons-nightcrew");
const folder = new URL("../cases/", import.meta.url);
const cases = JSON.parse(readFileSync(new URL("cases.json", folder), "utf8")) as Case[];

const check = (item: Case) =>
  prove(repo, `${item.commit}^`, item.commit, readFileSync(new URL(`probes/${item.probe}`, folder), "utf8"));

// Two cases at a time: each one already starts six containers.
const receipts: Receipt[] = [];
for (let i = 0; i < cases.length; i += 2) receipts.push(...(await Promise.all(cases.slice(i, i + 2).map(check))));

let wrong = 0;
for (const [i, item] of cases.entries()) {
  const receipt = receipts[i];
  const ok = receipt.verdict === item.expect;
  if (!ok) wrong++;
  console.log(`${ok ? "ok   " : "WRONG"} ${item.id}: ${receipt.verdict} (expected ${item.expect})`);
  console.log(`      old ${describe(receipt.base[0])}\n      new ${describe(receipt.head[0])}`);
}
console.log(`\n${cases.length - wrong} of ${cases.length} as expected`);
process.exitCode = wrong ? 1 : 0;
