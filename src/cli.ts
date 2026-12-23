import { readFileSync } from "node:fs";
import { Comparison, prove } from "./comparison.ts";
import { loadEnv } from "./env.ts";
import { render } from "./render.ts";
import { review } from "./review.ts";
import { describe } from "./verdict.ts";

const [command, repo, base, head, file] = process.argv.slice(2);
if (command === "prove" && file) {
  const receipt = await prove(repo, base, head, readFileSync(file, "utf8"));
  console.log(`Verdict: ${receipt.verdict}`);
  console.log(`Old ${receipt.baseSha.slice(0, 7)}: ${describe(receipt.base[0])}`);
  console.log(`New ${receipt.headSha.slice(0, 7)}: ${describe(receipt.head[0])}`);
} else if (command === "review" && head) {
  loadEnv();
  const comparison = new Comparison(repo, base, head);
  try {
    const description = file ? readFileSync(file, "utf8") : comparison.message;
    console.log(render(await review(comparison, description, { model: process.env.TWO_RAVENS_MODEL })));
  } finally {
    comparison.close();
  }
} else {
  console.error("Usage:\n  npm run review -- <repo> <base> <head> [description.md]\n  npm run prove -- <repo> <base> <head> <probe.py>");
  process.exitCode = 2;
}
