# The blind test set

48 real pull requests from 24 open-source Python projects and one of our own. `cases/blind.json` lists them. The agent sees
the pull request's text and code, never this list.

| Split | Regressions | Clean | Announced | Used for |
| --- | --- | --- | --- | --- |
| `seen` | 2 | 3 | 0 | Building the agent. Not a score |
| `dev` | 15 | 6 | 3 | Finding weaknesses and improving the agent |
| `held-out` | 10 | 4 | 5 | The final score only |

## Where the answers come from

**Regressions** (`mine.py`). A bug fix usually brings a test. We run that test on older and older versions until it passes,
then bisect to the change that broke it. The test must pass before that change, fail after it, and pass after the
project's own fix. No person or model decides this.

**Clean** (`quiet.py`). Refactors after which every test behaves as before, including the project's tests from about 80 merges
later. The tests must run at least 80% of the changed statements.

**Announced** (`quiet.py`). The change makes old tests fail, the same commit edits those tests, and its message says so.

A person then read every candidate (46 regressions, 28 clean, 24 announced) and kept 43. `kept.json` has them, with a note on each. Dropped were
very large changes, breaks that need another operating system, undocumented details, and refactors that aren't really clean.

## The split

`build.py` puts whole projects on one side by a hash, so nothing learned from a project's `dev` cases can help on its
`held-out` ones. It takes the first salt that gives every kind three cases on both sides. Nobody picks the hidden cases.

## Limits

- **"Clean" means that nobody has shown otherwise.** Two refactors passed every test and still broke callers, which we only saw
  by reading and running them. So when the agent proves a change in a clean case, a person reads it before it counts as wrong.
- These are public projects. The model may have seen their history during training.
- We read all cases, hidden ones too, to check them. The agent's instructions aren't changed because of a hidden case.
- Only projects that run with Python's standard library alone, and only breaks that a later fix came with a test for.

## Build it again

```bash
testset/mine.sh corpus 150 mine     # about 15 minutes, needs Docker
testset/mine.sh corpus 140 quiet    # about 15 minutes
python3 testset/build.py corpus
```

Both searches stop by the clock, so a new run can find other candidates. The versions in `cases/blind.json` stay the same.
