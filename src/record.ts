/** Saves a finished review as a recording that the screen can play without a server: npm run record -- <review> <name> */
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { RUNS } from "./cli.ts";
import { ReviewFolder } from "./steps.ts";

const [id, name] = process.argv.slice(2);
if (!id || !/^[\w-]+$/.test(name ?? "")) throw new Error("Usage: npm run record -- <review> <name>");
const folder = ReviewFolder.open(RUNS, id);
const { repo: _, ...start } = folder.start; // a path on this computer
const target = fileURLToPath(new URL("../web/replays/", import.meta.url));
mkdirSync(target, { recursive: true });
writeFileSync(`${target}${name}.json`, JSON.stringify({ start, events: folder.events }));
console.log(`web/replays/${name}.json, ${folder.events.length} events`);
