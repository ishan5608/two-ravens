import { appendFileSync } from "node:fs";
import type { ModelProvider, ModelRequest } from "@future-agi/omega-core";

/** A model that plays every agent by heart. It writes down whom it played, so that a test can count. */
export function team(log?: string, wait = 0): ModelProvider {
  const text = (request: ModelRequest) => request.messages.map(({ content }) => (typeof content === "string" ? content : JSON.stringify(content))).join("\n");
  const block = (name: string, inputs: string, body: string) => `### ${name}\n\`\`\`python\nimport shapes\nINPUTS = ${inputs}\ndef run(x):\n    return ${body}\n\`\`\`\n`;
  const angles: [string, string][] = [
    ["odd values", block("double", "[(2, 1), ([1], 2)]", "shapes.double(*x)")], ["removed lines", block("none", "[(None, 1)]", "shapes.double(*x)")],
    ["sizes and limits", block("size", "[5, 100, 101, 400]", "shapes.size(range(x))")], ["state and copies", block("box", "['a', ' a ']", "shapes.Box(x).show()")],
    ["combinations", block("mix", "[(1, 2), (2, 2)]", "shapes.double(*x)")], ["text in pieces", block("text", "['a b', 'c']", "shapes.double(x)")],
  ];
  const play = (request: ModelRequest): [string, string] => {
    const all = text(request);
    const angle = angles.find(([name]) => all.includes(`Your angle: ${name}.`));
    if (angle) return [angle[0], angle[1]];
    if (all.includes("the most likely break first")) return ["scout", block("likely", "[(4, 1)]", "shapes.double(*x)")];
    if (all.includes("Repair every one of them")) return ["mender", block("mended", "[(6, 1)]", "shapes.double(*x)")];
    if (all.includes("Take a closer look")) return ["closer", block("again", "[1]", "shapes.double(x)")];
    if (all.includes("Go through every line in order")) return ["reads", '{"lines": [{"line": 1, "kind": "internal", "says": ""}]}'];
    if (all.includes("Your only question: which claim")) return ["fit", '{"situations": [], "inputs": []}'];
    if (all.includes("would somebody who read the text")) return ["heard", '{"findings": []}'];
    const ids = [...all.matchAll(/^Finding (\d+)/gm)].map((match) => Number(match[1]));
    return ["judge", JSON.stringify({ findings: ids.map((id) => ({ id, input: "valid", matters: "high", same_as: 0, decided_by: 0, title: "It gives another result now", why: "Everyone who calls it." })) })];
  };
  return {
    id: "team", supports: ["text"],
    async generate(request) {
      const [role, content] = play(request);
      if (log) appendFileSync(log, `${role}\n`);
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
      return { content };
    },
  };
}
