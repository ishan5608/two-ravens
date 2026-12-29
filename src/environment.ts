import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { IMAGE, isolation } from "./sandbox.ts";

const READER = fileURLToPath(new URL("../sandbox/project.py", import.meta.url));
const LOADER = fileURLToPath(new URL("../sandbox/loads.py", import.meta.url));
const INSTALLER = fileURLToPath(new URL("../sandbox/install.py", import.meta.url));

/** Where both versions of a project run, and how their code is imported there. Plain data, so a resumed review can use it again. */
export interface Environment {
  /** The Docker image that both versions run in, and the Python in it that has the packages. */
  image: string;
  python: string;
  /** What was installed: what the project declares, and what turned out to be missing. */
  requirements: string[];
  /** Only packages from before this day, for an older pull request. Else empty. */
  before: string;
  /** Folders of the repository that imports start from. */
  roots: string[];
  /** Changed file → the name it's imported by. */
  modules: Record<string, string>;
  /** Files that the project's own build would have made, such as the one with its version. */
  files: Record<string, string>;
  /** Changed modules that can't be imported, and why. */
  broken: Record<string, string>;
  /** Something the review can't be sure of, to show in the report. */
  note?: string;
}

export function docker(args: string[], timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("docker", args, { timeout, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, DOCKER_BUILDKIT: "1" } }, (error, stdout, stderr) => (error ? reject(new Error(stderr.trim() || error.message)) : resolve(stdout)));
  });
}

/** Runs docker and hands over its output line by line, while it still runs. */
export function dockerLines(args: string[], timeout: number, onLine: (line: string) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, { stdio: ["ignore", "pipe", "pipe"], timeout, killSignal: "SIGKILL" });
    let rest = "";
    let errors = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      const lines = (rest + text).split("\n");
      rest = lines.pop()!;
      lines.forEach(onLine);
    });
    child.stderr.setEncoding("utf8").on("data", (text: string) => (errors = (errors + text).slice(-4000)));
    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (rest) onLine(rest);
      if (code === 0) resolve();
      else reject(new Error(errors.trim() || (signal ? `docker was stopped by ${signal}` : `docker ended with code ${code}`)));
    });
  });
}

const mount = (from: string, to: string) => ["--mount", `type=bind,src=${from},dst=${to},readonly`];
/** One name for all spellings of a package: Foo_bar is foo-bar. */
const plainName = (line: string) => /^[A-Za-z0-9._-]*/.exec(line.trim())![0].replace(/[-_.]+/g, "-").toLowerCase();

/** Keeps plain requirements only. The text comes from the pull request, so no options, links or paths reach pip. */
export function safeRequirements(lines: string[]): { good: string[]; refused: string[] } {
  const fine = (line: string) => /^[A-Za-z0-9][A-Za-z0-9._-]*\s*(\[[A-Za-z0-9._,\s-]*\])?\s*[^@\r\n\\]*$/.test(line) && !/\s--?[a-z]/i.test(line);
  const all = [...new Set(lines.map((line) => line.trim()))].sort();
  return { good: all.filter(fine), refused: all.filter((line) => !fine(line)) };
}

/** Packages whose import name isn't their name on PyPI. */
const PACKAGE_OF: Record<string, string> = {
  yaml: "PyYAML", PIL: "Pillow", bs4: "beautifulsoup4", cv2: "opencv-python-headless", sklearn: "scikit-learn", skimage: "scikit-image", dateutil: "python-dateutil", attr: "attrs", dotenv: "python-dotenv",
  jwt: "PyJWT", google: "protobuf", Crypto: "pycryptodome", OpenSSL: "pyOpenSSL", serial: "pyserial", usb: "pyusb", magic: "python-magic", docx: "python-docx", pptx: "python-pptx", fitz: "PyMuPDF", git: "GitPython",
  github: "PyGithub", telegram: "python-telegram-bot", zmq: "pyzmq", psycopg2: "psycopg2-binary", ruamel: "ruamel.yaml", pkg_resources: "setuptools<80", slugify: "python-slugify", multipart: "python-multipart",
  websocket: "websocket-client", socks: "PySocks", nacl: "PyNaCl", jose: "python-jose", mpl_toolkits: "matplotlib", grpc: "grpcio", Levenshtein: "python-Levenshtein", tlz: "toolz", distutils: "setuptools<80",
};

/** A Docker volume with uv, its downloads and one environment for each list of requirements. */
const PACKAGES = "two-ravens-packages";
/** What a sandbox needs to see the installed packages. It can't change them. */
export const packages = ["--mount", `type=volume,src=${PACKAGES},dst=/packages,readonly`];

/** Installs the requirements, or finds them installed already. */
async function install(image: string, requirements: string[], before: string, say: (line: string) => void): Promise<{ python: string; missing: string[] }> {
  if (requirements.length === 0) return { python: "python", missing: [] };
  const name = createHash("sha256").update(JSON.stringify([readFileSync(INSTALLER, "utf8"), image, requirements, before])).digest("hex").slice(0, 16);
  // Said only when it takes a while: usually everything is there already.
  const slow = setTimeout(() => say(`Getting the packages the project needs: ${requirements.join(", ").slice(0, 200)}`), 2500);
  try {
    const text = await docker(["run", "--rm", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", ...(before ? ["-e", `TWO_RAVENS_BEFORE=${before}`] : []), "--mount", `type=volume,src=${PACKAGES},dst=/packages`, ...mount(INSTALLER, "/install.py"), image, "python", "-I", "/install.py", name, ...requirements], 330_000);
    return { python: `/packages/env/${name}/bin/python`, missing: (JSON.parse(text) as { missing: string[] }).missing };
  } catch (error) {
    throw new Error(`The project's dependencies couldn't be installed: ${String(error).slice(-300)}`);
  } finally {
    clearTimeout(slow);
  }
}

interface Facts {
  python: string; projects: string[]; roots: string[]; modules: Record<string, string>; own: Record<string, string>; dependencies: string[]; extras: string[]; known: boolean;
  packages: { name: string; version: string | null; points: Record<string, Record<string, string>> }[]; generated: string[];
}
interface Problem { type: string; text: string; missing: string | null; metadata?: boolean }
type Dirs = Record<"old" | "new", string>;

const versionFile = (version: string) => `__version__ = version = ${JSON.stringify(version)}\n__version_tuple__ = version_tuple = (${version.split(".").map((part) => (/^\d+$/.test(part) ? part : JSON.stringify(part))).join(", ")},)\n__commit_id__ = commit_id = None\ndef __getattr__(name):\n    if any(word in name for word in ("version", "commit", "date", "dirty", "build", "revision", "git")):\n        return "unknown"\n    raise AttributeError(name)\n`;

/** What an installed package has and a plain copy of its repository doesn't: its name, version and entry points. */
function metadata(name: string, version: string, points: Record<string, Record<string, string>> = {}): Record<string, string> {
  const folder = `.two-ravens/${name.replace(/[^A-Za-z0-9.]+/g, "_")}-${version}.dist-info`;
  return {
    [`${folder}/METADATA`]: `Metadata-Version: 2.1\nName: ${name}\nVersion: ${version}\n`,
    [`${folder}/entry_points.txt`]: Object.entries(points).map(([group, items]) => `[${group}]\n${Object.entries(items).map(([key, target]) => `${key} = ${target}`).join("\n")}\n`).join("\n"),
  };
}

function writeFiles(dirs: Dirs, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    for (const dir of new Set(Object.values(dirs))) {
      // The project's own files stay as they are.
      if (path.split("/").includes("..") || path.startsWith("/") || existsSync(join(dir, path))) continue;
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
  }
}

/** Tries to import the changed modules on one version. */
async function load(dir: string, { image, python, roots }: Pick<Environment, "image" | "python" | "roots">, modules: string[]): Promise<Record<string, Problem | null>> {
  const folder = mkdtempSync(join(tmpdir(), "two-ravens-loads-"));
  try {
    chmodSync(folder, 0o755);
    writeFileSync(join(folder, "job.json"), JSON.stringify({ roots, modules }));
    const limits = isolation.map((option) => (option === "512m" ? "1500m" : option === "1" ? "4" : option));
    const text = await docker(["run", "--rm", ...limits, ...mount(dir, "/repo"), ...mount(folder, "/job"), ...mount(LOADER, "/loads.py"), ...packages, "-e", "PYTHONDONTWRITEBYTECODE=1", "-e", "HOME=/tmp", "-w", "/tmp", image, python, "/loads.py"], 60_000);
    return JSON.parse(text.slice(text.lastIndexOf("two-ravens:") + "two-ravens:".length));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * Makes both versions run: installs what the project says it needs, imports the changed modules, and when something is
 * missing, looks for it and tries again. Both versions share one image, so a difference comes from the project's own code.
 */
export async function prepareEnvironment(dirs: Dirs, changed: string[], say: (line: string) => void = () => {}, date = new Date()): Promise<Environment> {
  const DAY = 86_400_000;
  const before = Date.now() - date.getTime() > 30 * DAY ? new Date(date.getTime() + DAY).toISOString().slice(0, 10) : "";
  const facts = JSON.parse(await docker(["run", "--rm", ...isolation, ...mount(dirs.old, "/old"), ...mount(dirs.new, "/new"), ...mount(READER, "/read.py"), IMAGE, "python", "-I", "/read.py", ...changed], 90_000)) as Facts;
  const image = process.env.TWO_RAVENS_IMAGE ?? `python:${facts.python}-slim`;
  const { good, refused } = safeRequirements(facts.dependencies);
  const requirements = [...good];
  const roots = [...facts.roots, ".two-ravens"];
  const files: Record<string, string> = {};
  for (const { name, version, points } of facts.packages) Object.assign(files, metadata(name, version ?? "1.0", points));
  for (const path of facts.generated) if (path.endsWith(".py")) files[path] = versionFile(facts.packages[0]?.version ?? "1.0");
  writeFiles(dirs, files);

  const modules = [...new Set(Object.values(facts.modules))];
  const ownPackages = new Set(modules.map((name) => name.split(".")[0]));
  const offers = [...safeRequirements(facts.extras).good, ...good];
  /** A folder at or above the module's file that has the wanted one. Scripts import what lies next to them. */
  const beside = (module: string, wanted: string): string | undefined => {
    const path = Object.entries(facts.modules).find(([, name]) => name === module)?.[0] ?? "";
    for (let folder = dirname(path); ; folder = dirname(folder)) {
      const here = folder === "." ? "" : folder;
      if (!roots.includes(here) && (existsSync(join(dirs.new, here, `${wanted}.py`)) || existsSync(join(dirs.new, here, wanted, "__init__.py")))) return here;
      if (here === "") return undefined;
    }
  };
  const tried = new Set<string>();
  const guessed: string[] = [];
  let missing: string[] = [];
  let problems: Record<string, Problem> = {};
  let python = "python";
  for (let round = 0; round < 8; round++) {
    ({ python, missing } = await install(image, requirements, before, say));
    if (round === 0 && modules.length > 0) say("Checking that the changed code can be loaded");
    const sides = await Promise.all((["old", "new"] as const).map((side) => {
      const there = Object.entries(facts.modules).filter(([path]) => existsSync(join(dirs[side], path))).map(([, name]) => name);
      return load(dirs[side], { image, python, roots }, [...new Set(there)]);
    }));
    problems = Object.fromEntries(sides.flatMap((loads) => Object.entries(loads)).filter((entry): entry is [string, Problem] => entry[1] !== null));
    const more: string[] = [];
    let changedSomething = false;
    for (const [module, problem] of Object.entries(problems)) {
      // "cannot import name '_version' from 'project'" is the same thing said differently.
      const unnamed = /cannot import name '(\w+)' from (?:partially initialized module )?'([\w.]+)'/.exec(problem.text);
      const advice = /pip install\s+["'`]?([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(problem.text)?.[1];
      const name = problem.missing ?? (unnamed && !existsSync(join(dirs.new, `${unnamed[1]}.py`)) ? `${unnamed[2]}.${unnamed[1]}` : advice && !facts.packages.some((item) => plainName(item.name) === plainName(advice)) ? advice : null);
      if (!name || tried.has(name)) continue;
      tried.add(name);
      const top = name.split(".")[0];
      if (problem.metadata || name === advice) {
        // It asks which version of a package is installed. For the project itself, that's what only its build knows.
        const own = facts.packages.some((item) => plainName(item.name) === plainName(name)) || ownPackages.has(name.replaceAll("-", "_"));
        if (own) Object.assign(files, metadata(name, facts.packages[0]?.version ?? "1.0"));
        else more.push(offers.find((line) => plainName(line) === plainName(name)) ?? name);
      } else if (ownPackages.has(top)) {
        const root = roots.find((folder) => existsSync(join(dirs.new, folder, top)));
        if (!/version|about|_build|_meta/i.test(name.split(".").at(-1)!) || root === undefined) continue;
        files[join(root, `${name.replaceAll(".", "/")}.py`)] = versionFile(facts.packages[0]?.version ?? "1.0");
      } else if (beside(module, top) !== undefined) {
        roots.push(beside(module, top)!);
      } else if (facts.own[top] !== undefined && !roots.includes(facts.own[top])) {
        roots.push(facts.own[top]);
      } else {
        const wanted = PACKAGE_OF[top] ?? top;
        // The module railroad comes from the declared railroad-diagrams.
        const like = (line: string) => plainName(line).split("-").includes(plainName(top)) && !/^types-|-stubs$/.test(plainName(line));
        const offer = offers.find((line) => plainName(line) === plainName(wanted) || plainName(line) === plainName(top)) ?? offers.filter(like).sort((a, b) => plainName(a).length - plainName(b).length)[0];
        if (!offer && !/^[A-Za-z0-9._<-]+$/.test(wanted)) continue;
        if (!offer) guessed.push(wanted);
        more.push(offer ?? wanted);
      }
      changedSomething = true;
    }
    if (!changedSomething) break;
    writeFiles(dirs, files);
    requirements.push(...new Set(more));
  }

  const lost = [...missing.filter((line) => !guessed.includes(line)), ...refused];
  const found = guessed.filter((line) => !missing.includes(line));
  const notes = [
    lost.length > 0 ? `These dependencies couldn't be installed from ready-made wheels: ${lost.slice(0, 8).join(", ")}${lost.length > 8 ? ` and ${lost.length - 8} more` : ""}.` : "",
    found.length > 0 ? `The project doesn't declare ${found.join(", ")}, but its code asks for it, so the newest version was installed.` : "",
  ].filter(Boolean);
  return { image, python, requirements, before, roots, modules: facts.modules, files, broken: Object.fromEntries(Object.entries(problems).map(([name, { type, text }]) => [name, `${type}: ${text}`.replace(/\s+/g, " ").slice(0, 200)])), ...(notes.length > 0 ? { note: notes.join(" ") } : {}) };
}

/** Uses an environment again that an earlier process of this review prepared. */
export async function restoreEnvironment(dirs: Dirs, environment: Environment, say?: (line: string) => void): Promise<void> {
  writeFiles(dirs, environment.files);
  await install(environment.image, environment.requirements, environment.before, say ?? (() => {}));
}
