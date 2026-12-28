# Two Ravens

*One flies over the old code, one over the new. Each reports only what it saw.*

A pull request reviewer for Python that only reports behaviour changes it has proved by running code.

Give it a link to a GitHub pull request. Stop it whenever you like: it carries on where it was.

## How it works

1. The agent reads the diff and the code around it, and looks for ways a caller could notice the change.
2. For each suspicion it writes a probe: a small Python file whose `probe()` returns what it observed.
3. The probe runs three times on the old code and three times on the new, each in a fresh container with no network, no
   secrets and no write access to the code.
4. Only a difference that is stable on both sides counts as a change. The agent never says what the result should be.
5. A separate run traces which changed lines each probe ran. The report lists what no probe reached.
6. The agent reports. A finding without a proven change is refused, and a proven change it leaves out is added by code.
7. Future AGI's groundedness eval compares each finding's title with its evidence. A title the evidence doesn't support goes
   back to the agent once, and is replaced by neutral words if it's still wrong.
8. The maintainer decides: comment, intended, or skip. Only approved findings are posted, after a "yes". What was intended is
   remembered (Omega's memory store) and shown to the agent in the project's next review. It never hides a finding.

## Stop it halfway

Every model reply, probe result and title check is on disk before the review goes on. `npm run resume` runs the same Omega agent
again, but answers it from the saved steps first. That rebuilds its whole state, and only unfinished work runs again.

- `tests/resume.test.ts` cuts a review after every step, and in the middle of a write: same report, nothing saved is repeated.
- `tests/kill.test.ts` kills a real process with `kill -9` at six points, some while a probe runs in Docker. No API key needed.

## Run it

Needs Node 22.18+, git, Docker, and a Gemini API key for reviews (`scripts/set-key.sh` checks and saves it).

```bash
npm install
docker pull python:3.11-slim
npm test
npm run review -- https://github.com/psf/requests/pull/7671
npm run review -- <repo> <base> <head> [description.md]     # a local repository
npm run resume                                              # the newest unfinished review
npm run decide                                              # approve, skip or mark as intended
npm run memory -- psf/requests                              # what it remembers; add "forget 1" to remove one
npm run prove -- <repo> <base> <head> <probe.py>
```

Optional, in `.env`: `FI_API_KEY` and `FI_SECRET_KEY` turn on Future AGI tracing and the title check (set
`OMEGA_FI_CAPTURE_CONTENT=true` to see prompts and results in the trace). Without them, titles aren't checked. `GITHUB_TOKEN` is
needed for private repositories and for posting.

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
- Declared dependencies are installed only from ready-made wheels. Projects that must be compiled, or that name their dependencies
  only in `setup.py`, may not work, and the report says so.
- A resumed review needs the same version of Two Ravens that started it.
- "Covered by an earlier decision" is the model's judgement, so those findings are still shown, at the end.

## What was built when

Everything here was started on Dec 23, 2026. Five of the test pull requests come from Night Crew, our own project for another
hackathon (Dec 17-23, 2026).

## Similar tools

- [twinrun](https://github.com/lakshanmuruganandam/twinrun) also runs old and new Python code on the same inputs. It
  generates the inputs without a model, and skips instance methods because they need an object. Two Ravens uses an agent to
  set up such objects.
- [CounterProof](https://github.com/hippoley/CounterProof) checks claims about a pull request by replaying evidence.
