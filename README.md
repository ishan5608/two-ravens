# Two Ravens

*One flies over the old code, one over the new. Each reports only what it saw.*

A pull request reviewer for Python that only reports behaviour changes it has proved by running code.

**Status:** works on local git repositories. It doesn't post to GitHub or remember past decisions yet.

## How it works

1. The agent reads the diff and the code around it, and looks for ways a caller could notice the change.
2. For each suspicion it writes a probe: a small Python file whose `probe()` returns what it observed.
3. The probe runs three times on the old code and three times on the new, each in a fresh container with no network, no
   secrets and no write access to the code.
4. Only a difference that is stable on both sides counts as a change. The agent never says what the result should be.
5. A separate run traces which changed lines each probe ran. The report lists what no probe reached.
6. The agent reports. A finding without a proven change is refused, and a proven change it leaves out is added by code.

## Run it

Needs Node 22.18+, git, Docker, and a Gemini API key for reviews (`scripts/set-key.sh` checks and saves it).

```bash
npm install
docker pull python:3.11-slim
npm test
npm run review -- <repo> <base> <head> [description.md]
npm run prove -- <repo> <base> <head> <probe.py>
```

The blind test runs the agent on real pull requests without telling it where to look. [How the test set was built](testset/README.md).

```bash
npm run blind                                   # the development cases; downloads the projects on the first run
npm run blind -- toolz-1aa72d --repeats 3       # one case, three times
npm run blind -- --split held-out               # only for the final score
```

`npm run cases` checks the runner alone, with hand-written probes. It needs `TWO_RAVENS_TARGET`, a clone of
`ishan5608/boltons-nightcrew`.

## Results so far

Blind test on Dec 23, 2026 with `gemini-3.5-flash-lite`: real merged pull requests, three reviews each, no hints.

| Pull requests | Right | What happened |
| --- | --- | --- |
| 2 with a known regression | 5 of 6 | All 6 proved the regression. One called it announced, because the title says "rename" |
| 2 clean | 6 of 6 | No false alarm, and the changed code was run |
| 1 clean, in a private class | 0 of 3 | No false alarm, but no probe reached the change. The report says so |

After that run the "announced" question was reworded, and PR #97 came out right 3 of 3. **These five pull requests were used to
improve the agent, so this isn't a fair score.** That needs pull requests it has never seen.

## Limits

- A change can be intended. The runner proves that behaviour changed, not that the change is wrong.
- Code that only private names can reach is reported as not checked.
- The title of a finding and "is it announced?" are the model's judgement. The results under them are not.
- "No change found" covers only what was probed.
- The code under test shares a process with the harness, so code written to cheat could fake a result.
- The container has only Python's standard library: target projects with dependencies aren't supported yet.

## Similar tools

- [twinrun](https://github.com/lakshanmuruganandam/twinrun) also runs old and new Python code on the same inputs. It
  generates the inputs without a model, and skips instance methods because they need an object. Two Ravens uses an agent to
  set up such objects.
- [CounterProof](https://github.com/hippoley/CounterProof) checks claims about a pull request by replaying evidence.
