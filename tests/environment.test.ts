import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { prepareEnvironment, safeRequirements } from "../src/environment.ts";
import { IMAGE, runProbe } from "../src/sandbox.ts";

const root = mkdtempSync(join(tmpdir(), "two-ravens-environment-"));
chmodSync(root, 0o755);
after(() => rmSync(root, { recursive: true, force: true }));
function project(name: string, files: Record<string, string>): string {
  mkdirSync(join(root, name));
  for (const [file, text] of Object.entries(files)) writeFileSync(join(root, name, file), text);
  return join(root, name);
}

test("only plain requirements reach pip", () => {
  assert.deepEqual(safeRequirements(["b>=1,<2", "a[x]~=1.0; python_version < '4'"]), ["a[x]~=1.0; python_version < '4'", "b>=1,<2"]);
  for (const bad of ["--index-url https://evil.example", "a --index-url=x", "a @ https://evil.example/a.whl", "../local", "a\n-r /etc/passwd"]) assert.throws(() => safeRequirements([bad]), /can't install/, bad);
});
test("a probe can use a declared dependency", async () => {
  const source = project("wheel", { "pyproject.toml": '[project]\nname = "x"\ndependencies = ["six==1.17.0"]\n', "lib.py": "import six\nVERSION = six.__version__\n" });
  const probe = project("probe", { "probe.py": "import lib\ndef probe():\n    return lib.VERSION\n", "changed.json": "[]" });
  const { image } = await prepareEnvironment(source);
  assert.deepEqual(await runProbe(source, probe, 1, image), { kind: "returned", text: "'1.17.0'" });
});
test("older ways to declare dependencies", async () => {
  assert.deepEqual(await prepareEnvironment(project("none", { "setup.cfg": "[metadata]\nname = x\n" })), { image: IMAGE });
  assert.match((await prepareEnvironment(project("cfg", { "setup.cfg": "[options]\ninstall_requires =\n    six==1.17.0\n" }))).image, /^two-ravens-env:/);
  assert.match((await prepareEnvironment(project("setup", { "setup.py": "raise SystemExit('must not run')\n" }))).note ?? "", /setup, which Two Ravens doesn't do/);
});
