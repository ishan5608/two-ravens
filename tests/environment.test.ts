import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { prepareEnvironment, restoreEnvironment, safeRequirements } from "../src/environment.ts";
import { Swarm } from "../src/swarm.ts";

const root = mkdtempSync(join(tmpdir(), "two-ravens-environment-"));
chmodSync(root, 0o755);
after(() => rmSync(root, { recursive: true, force: true }));
function project(name: string, files: Record<string, string>): { old: string; new: string } {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name, file)), { recursive: true });
    writeFileSync(join(root, name, file), text);
  }
  return { old: join(root, name), new: join(root, name) };
}
const run = async (dirs: { old: string; new: string }, environment: { image: string; python: string; roots: string[] }, code: string) =>
  (await new Swarm({ dirs, image: environment.image, python: environment.python, roots: environment.roots, places: [] }).fly([{ id: 1, name: "t", code: `${code.replace(/: (.*)$/s, "")}\nINPUTS = [0]\ndef run(x):\n    return ${code.replace(/^.*?: /s, "")}\n` }], 0))[0];

test("only plain requirements reach pip", () => {
  assert.deepEqual(safeRequirements(["b>=1,<2", "a[x]~=1.0; python_version < '4'"]).good, ["a[x]~=1.0; python_version < '4'", "b>=1,<2"]);
  for (const bad of ["--index-url https://evil.example", "a --index-url=x", "a @ https://evil.example/a.whl", "../local", "a\n-r /etc/passwd"]) assert.deepEqual(safeRequirements([bad]), { good: [], refused: [bad] });
});
test("installs what is declared, and the project knows its own version", async () => {
  const dirs = project("wheel", { "pyproject.toml": '[project]\nname = "my-lib"\nversion = "4.5"\ndependencies = ["six==1.17.0"]\n', "lib.py": "import six\nfrom importlib.metadata import version\nVERSION = six.__version__, version('my-lib')\n" });
  const environment = await prepareEnvironment(dirs, ["lib.py"]);
  assert.deepEqual(environment.broken, {});
  assert.equal((await run(dirs, environment, "import lib: lib.VERSION")).flights[0].old.text, "('1.17.0', '4.5')");
});
test("finds the needs of one project among many, and another one beside it", async () => {
  const dirs = project("many", {
    "pyproject.toml": "[tool.ruff]\nline-length = 99\n",
    "packages/one/pyproject.toml": '[project]\nname = "one"\ndynamic = ["version"]\ndependencies = ["six", "two"]\n[tool.hatch.build.hooks.vcs]\nversion-file = "src/one/_version.py"\n',
    "packages/one/src/one/__init__.py": "from one._version import __version__\nimport six, two\n", "packages/one/src/one/deep/__init__.py": "", "packages/one/src/one/deep/part.py": "def f():\n    return 'found'\n",
    "packages/two/two/__init__.py": "", "packages/two/pyproject.toml": '[project]\nname = "two-not-on-pypi-of-course"\n',
  });
  const environment = await prepareEnvironment(dirs, ["packages/one/src/one/deep/part.py"]);
  assert.deepEqual([environment.modules["packages/one/src/one/deep/part.py"], environment.broken], ["one.deep.part", {}]);
  assert.equal((await run(dirs, environment, "from one.deep.part import f: f()")).flights[0].old.text, "'found'");
});
test("reads setup.py without running it, and finds what nobody declared", async () => {
  const dirs = project("setup", { "setup.py": "from setuptools import setup\nNEEDS = ['six']\nsetup(name='old', install_requires=NEEDS + ['idna'], python_requires='>=3.12')\nraise SystemExit('must not run')\n", "old/__init__.py": "import sys, six, idna, attr\nPYTHON = sys.version_info[:2] >= (3, 12)\n" });
  const environment = await prepareEnvironment(dirs, ["old/__init__.py"]);
  assert.deepEqual([environment.requirements, environment.broken], [["idna", "six", "attrs"], {}]);
  assert.match(environment.note ?? "", /doesn't declare attrs/);
  assert.equal((await run(dirs, environment, "import old: old.PYTHON")).flights[0].old.text, "True");
});
test("an older change gets the packages of its time, and a script finds the file next to it", async () => {
  const dirs = project("past", { "pyproject.toml": '[project]\nname = "past"\ndependencies = ["idna"]\n', "tool/main.py": "import helper, idna\nVERSION = idna.__version__\n", "tool/helper.py": "" });
  const environment = await prepareEnvironment(dirs, ["tool/main.py"], () => {}, new Date("2024-01-10"));
  assert.deepEqual([environment.before, environment.broken], ["2024-01-11", {}]);
  assert.equal((await run(dirs, environment, "from main import VERSION: VERSION")).flights[0].old.text, "'3.6'");
});
test("a dependency that can't be installed doesn't stop the rest, and what stays broken is named", async () => {
  const dirs = project("lost", { "pyproject.toml": '[project]\nname = "lost"\ndependencies = ["six", "two-ravens-no-such-package-1"]\n', "fine.py": "import six\n", "bad.py": "import two_ravens_no_such_package_1\n" });
  const environment = await prepareEnvironment(dirs, ["fine.py", "bad.py"]);
  assert.deepEqual(Object.keys(environment.broken), ["bad"]);
  assert.match(environment.note ?? "", /couldn't be installed.*two-ravens-no-such-package-1/);
  await restoreEnvironment(dirs, environment, (line) => assert.fail(`did it again: ${line}`));
});
