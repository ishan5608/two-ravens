/** One review in a process of its own, for kill.test.ts: real git, Docker and saved steps, with a scripted model. */
import { scriptedModel } from "@future-agi/omega-core/testing";
import { Comparison } from "../src/comparison.ts";
import { render } from "../src/render.ts";
import { review } from "../src/review.ts";
import { RunFolder } from "../src/runlog.ts";

const run = RunFolder.open(process.argv[2]);
const unlock = run.lock();
const log = run.openLog();
const probe = (n: number) => ({ toolCalls: [{ id: `${n}`, name: "run_probe", arguments: { question: "q", code: `import lib\ndef probe():\n    return lib.double(${n})\n` } }] });
const turns = [
  probe(1), probe(2),
  { toolCalls: [{ id: "3", name: "report", arguments: { findings: [{ probe: 2, title: "Doubling 2 changed", announced: "no" }] } }] },
  "done",
].slice(log.saved.replies);
const comparison = new Comparison(run.start.repo, run.start.baseSha, run.start.headSha);
const result = await review(comparison, run.start.description, { log, provider: scriptedModel({ turns: turns.length > 0 ? turns : ["never asked for"] }) });
comparison.close();
run.finish(result, render(result));
unlock();
