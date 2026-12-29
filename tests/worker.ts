/** One review in a process of its own, for review.test.ts, with a model that knows its lines. */
import { join } from "node:path";
import { runReview } from "../src/review.ts";
import { ReviewFolder } from "../src/steps.ts";
import { team } from "./team.ts";

const [root, id, answer] = process.argv.slice(2);
const folder = ReviewFolder.open(root, id);
await runReview(folder, { provider: team(join(folder.path, "calls.log"), 30), ...(answer ? { answer: JSON.parse(answer) } : {}) });
