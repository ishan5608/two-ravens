// Copies the raven drawings out of the design mockup: node scripts/copy-ravens.mjs <mockup.html>
// It writes web/frames.js and the tab icon. Nothing else of the mockup is taken, least of all its sample data.
import { readFileSync, writeFileSync } from "node:fs";

const text = readFileSync(process.argv[2], "utf8");
const start = text.indexOf("const FRAMES = {");
const end = text.indexOf("\n};", start);
if (start < 0 || end < 0) throw new Error("No raven drawings in that file");
const frames = new Function(`${text.slice(start, end + 3)}\nreturn FRAMES;`)();
for (const [name, parts] of Object.entries(frames)) {
  if (parts.length !== 9 || parts.some((path) => !/^(?:M\d+ \d+h\d+v\d+h-\d+z)*$/.test(path))) throw new Error(`Unexpected drawing: ${name}`);
}
const web = (name) => new URL(`../web/${name}`, import.meta.url);
writeFileSync(web("frames.js"), `// Made by scripts/copy-ravens.mjs from the design mockup. Each pose has nine parts:\n// far wing, body, wing, feathers, rim light, lower beak, upper beak, legs, eye.\nexport const FRAMES = {\n${Object.entries(frames).map(([name, parts]) => `  ${name}: [\n${parts.map((path) => `    "${path}",`).join("\n")}\n  ],`).join("\n")}\n};\n`);

const LIGHT = ["#3B3745", "#17141C", "#2C2834", "#4A4553", "#57535F", "#3A3641", "#6B6673", "#3A3641", "#9B111E"];
const DARK = ["#3B3746", "#4A4754", "#6A6675", "#8B8794", "#D6D2C8", "#6A6675", "#8B8794", "#6A6675", "#E5383B"];
const bird = (colours) => frames.level.map((path, i) => (path ? `<path fill="${colours[i]}" d="${path}"/>` : "")).join("");
writeFileSync(web("raven.svg"), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="4 6 32 32" shape-rendering="crispEdges"><style>.d{display:none}@media(prefers-color-scheme:dark){.d{display:inline}.l{display:none}}</style><g class="l">${bird(LIGHT)}</g><g class="d">${bird(DARK)}</g></svg>\n`);
console.log(`${Object.keys(frames).join(", ")}: ${Object.keys(frames).length} poses`);
