import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { postComment, type PullRequest } from "./github.ts";
import type { Decisions } from "./memory.ts";
import { render } from "./render.ts";
import type { Review } from "./review.ts";
import type { RunFolder } from "./runlog.ts";

/** Asks the maintainer about each finding. Nothing is posted that they didn't approve, word for word. */
export async function decide(run: RunFolder, review: Review, decisions: Decisions, pull: PullRequest | undefined, ask: (question: string) => Promise<string>, post = postComment): Promise<string | undefined> {
  const approved: Review["findings"] = [];
  for (const finding of review.findings) {
    console.log(`\n${finding.title}`);
    let answer = "";
    while (!["c", "i", "s"].includes(answer)) answer = (await ask("  [c]omment on it, [i]ntended, or [s]kip? ")).trim().toLowerCase();
    if (answer === "c") approved.push(finding);
    if (answer === "i") {
      const reason = (await ask("  Why is it intended? This is remembered for later reviews: ")).trim();
      await decisions.add(`Intended: ${finding.title}${reason ? ` Reason: ${reason}` : ""}`);
    }
  }
  if (approved.length === 0) {
    console.log("\nNothing to comment on.");
    return undefined;
  }
  // Only what was approved: unexplained probes are for the maintainer, not for the pull request.
  const comment = render({ ...review, findings: approved, unreported: [] });
  writeFileSync(join(run.path, "comment.md"), comment);
  console.log(`\n${comment}\nSaved as ${join(run.path, "comment.md")}`);
  if (pull && (await ask(`Post this comment on ${pull.owner}/${pull.repo}#${pull.number}? Type yes: `)).trim().toLowerCase() === "yes") {
    console.log(`Posted: ${await post(pull, comment)}`);
  }
  return comment;
}
