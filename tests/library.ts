import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const OLD = `"""Shapes for tests."""


def double(n, times=1):
    """Doubles a number, or every number of a list."""
    if n is None:
        return 0
    if isinstance(n, list):
        return [item * 2 for item in n]
    return n * 2


def size(items):
    seen = []
    for item in items:
        if item not in seen:
            seen.append(item)
    return len(seen)


class Box:
    def __init__(self, label="box"):
        self.label = label

    def _name(self):
        return self.label.strip()

    def show(self):
        return "<" + self._name() + ">"
`;
/** double() lost its None, size() loses count above 100, and _name() no longer strips. */
export const NEW = OLD.replace('    if n is None:\n        return 0\n', "").replace("    return len(seen)", "    return min(len(seen), 100)").replace("return self.label.strip()", "return self.label");

/** A git repository with an old and a new version of a small library. */
export function library(old = OLD, now = NEW, message = "Faster shapes"): { root: string; repo: string; git: (...args: string[]) => string } {
  const root = mkdtempSync(join(tmpdir(), "two-ravens-test-"));
  const repo = join(root, "repo");
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]).toString().trim();
  execFileSync("git", ["init", "-q", repo]);
  mkdirSync(join(repo, "shapes"));
  mkdirSync(join(repo, "tests"));
  writeFileSync(join(repo, "README.md"), "# Shapes\n\n```python\nfrom shapes import double\ndouble(4)\n```\n");
  writeFileSync(join(repo, "tests", "test_shapes.py"), "from shapes import double, size\n\n\ndef test_double():\n    assert double(2) == 4\n");
  writeFileSync(join(repo, "shapes", "__init__.py"), old);
  git("add", ".");
  git("commit", "-q", "-m", "old");
  writeFileSync(join(repo, "shapes", "__init__.py"), now);
  git("commit", "-q", "-am", message);
  return { root, repo, git };
}
