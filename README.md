# Two Ravens

*Does this pull request do what it says, and nothing else?*

Coding agents write confident descriptions: "Refactor. No behaviour change." Two Ravens checks whether that's true, by
running the old and the new code on hundreds of inputs and comparing what comes out.

- **Muninn** reads the description, lists what it promises, and checks each promise.
- **Huginn** looks for what the description doesn't mention.

Give it a link to a Python pull request on GitHub. Stop it whenever you like: it carries on where it was.

## Run it

Needs Node 22.18+ and git. To look at the finished check, that's all. For a check of your own it also needs Docker and a free
Gemini API key. Free keys from NVIDIA (`NVIDIA_API_KEY`) and Groq (`GROQ_API_KEY`) add more models and more checks a day.

```bash
git clone https://github.com/ishan5608/two-ravens && cd two-ravens
npm install
npm start                 # the screen, at http://localhost:4177
scripts/set-key.sh        # for your own checks: asks for the Gemini key, tests it, saves it in .env. Then start again
```

Or in a terminal:

```bash
npm run review -- https://github.com/psf/requests/pull/7671
npm run review -- <repo> <base> <head> [description.md]     # a local repository
npm run resume                                              # goes on with a review that was stopped
npm run decide                                              # comment, intended or skip, for each surprise
npm run memory -- psf/requests                              # what it remembers; add "forget 1" to remove one
```

Optional, in `.env`: `FI_API_KEY` and `FI_SECRET_KEY` turn on Future AGI tracing and the title check. `GITHUB_TOKEN` is
needed for private repositories and for posting comments.

## How it works

1. **Make it run.** Both versions are copied out of git. The project's needs are read without running its setup and installed
   from ready-made wheels, as they were on the day of the change. Then the changed modules are imported. If something is
   missing, it's looked for and installed. Monorepos, old `setup.py` projects and version files that only a build makes work too.
2. **Seven agents write trials.** A trial is a small Python file with a list of inputs and one use of the library. Six
   Huginn agents each have one way to break a change: odd values, removed lines, sizes, state, combinations, text. Muninn
   lists the promises, word for word, and writes trials for them. Sentences like "no behaviour change" are found by code, so
   the most important promise is never missed. One kind of trial needs no model: when a public class changed, code sets each
   of its public settings, also inside its parts, and takes the object through copy, deep copy and pickle.
3. **The flight.** Every trial runs on both versions. The runner adds hundreds of inputs of its own by changing one thing
   at a time: `None`, empty, another type, repeated, 40 times longer, words from the diff, a sign in front of a word. Random numbers, ids, temporary
   names and the clock are the same for both versions, so chance never looks like a change.
4. **A closer look.** One more agent sees the results and writes trials for changed lines that no input has reached. Meanwhile
   the strongest free model has thought for a minute or two about what most likely broke. And trials that didn't work, about
   four in ten, go back once with the error and a list of what the library really offers. All of them fly in this second round.
5. **Settle.** Differences run twice more in new containers, each time with another hash seed. What doesn't come back exactly
   is dropped, with one exception: when the old version always gives the same answer and only the new one changes with the
   seed, that is a break that shows in some runs, and the report says so. Then long inputs are made as small as possible. A
   short one that an agent wrote stays, because it looks like something people really write.
6. **Three votes.** Which promise speaks of which changed input? What no promise speaks of is a surprise. Code sets limits here:
   an error in place of another error never proves a fix, and something that worked and now fails only belongs to a promise
   whose own words speak of refusing or removing.
7. **The maintainer decides**: comment, intended or skip. Nothing is posted without a yes. What was intended is remembered
   and shown to the agents at the project's next review.

It's one [Omega](https://github.com/future-agi) workflow. Agents propose, code decides.

## The screen

The start page has a finished check to look at, so you can see a result before you run one. It's a recording of a real check:
watch it run, skip to the end, and try the decisions. Nothing is sent from a recording.

Every mark is one input that ran on both versions: short and grey for the same result, tall for a different one. Red marks
belong to a finding, gold ones to a promise. Tall grey ones differ too, but they are small, or don't clearly belong to one
finding or promise, so the screen doesn't guess. Point at a mark and a lens enlarges it, while Huginn says what was tried
there. A click opens it. The first time, the ravens show you around.

Every finding has an address of its own, and Back leads back. A link to a pull request can be pasted anywhere on the page.

Everything works by keyboard: `C` comment, `I` intended, `S` skip, `U` undo, `1` to `9` open a finding, `T` light or dark, `?`
shows them all. You can edit your part of the comment and preview it before it's posted. Decisions are sent once, after the last one, and
only after five seconds in which `U` takes them back.

The controls float on glass and the evidence lies on plain cards, after Apple's Liquid Glass. The glass under the ravens is
calculated: its edge bends the light by the law of refraction, the ravens are mirrored in it, and where one lands the surface
sinks and ripples. It is only drawn while something moves. Without WebGL 2, or where it's too slow without a graphics card, the
page uses a plain blur. Chrome and Edge also bend what lies behind the bars and menus, other browsers only blur it.

## Free models, used in full

Every free model has limits a minute and a day. `src/traffic.ts` keeps one logbook of them for all running checks. Small
questions go to the models that only take small ones, large ones to the rest, and a model that refuses is left alone for as
long as it asks. When all are used up, the check pauses and says when to carry on. `npm run traffic` shows who is free.

`src/scout.ts` can send the search for the likeliest breaks, the judging of what was found, or both to a paid model instead.
It's off by default, writes down what every request costs, and stops at a limit. From there on the free models take over.
Every score says which models were used.

## Why it can't bluff

| The model could | What stops it |
| --- | --- |
| claim a change that isn't there | Results come only from running the code, twice more to be sure |
| invent a promise | A quote that isn't in the description, word for word, is thrown out |
| invent an example | The script under each finding is made by code, and ran on both versions before it's shown. Where that isn't possible, the report says so |
| blame the change for an old problem | An error that the old version also gives for other inputs is no finding |
| fake a situation that no caller has | A trial that swaps parts of the library, or uses its private names, is refused |
| hide something it found | An error, a hang or lost data is always listed, whatever the model thinks of it |
| write a title that says too much | Code checks every name and value in it, Future AGI's groundedness eval checks the rest. If it fails, code writes the title |
| sound sure about code it never ran | The report lists changed lines that no input reached |

## Stop it halfway

Every step is on disk before the next one starts, next to Omega's own checkpoint. "Stop" sends a real SIGKILL to the review's
process. "Carry on" starts a new one, which reads the finished steps back and only does the rest.

`tests/review.test.ts` kills a real process at many different points and compares the report with one that was never
stopped. It doesn't need an API key.

## The sandbox

The code under review comes from a stranger. It runs in containers without network, secrets or a writable disk, as an
unprivileged user. Installing uses wheels only, so no code of a package runs while there's a network. The local web server
answers only to pages it served itself.

Downloaded packages stay in one Docker volume, so the second review of a project starts within seconds. To remove them:
`docker volume rm two-ravens-packages`.

## Results

The blind test: the agent gets a real, merged change and its text, and nothing else. For a regression it's right only if it shows the
very break that the project repaired later. These are the 24 development cases, on free models. We improved the agent with
them, so they flatter it. Another set stays unseen until the agent is frozen, and is then scored once.

| | First version | Rebuilt, Dec 31, 2026 |
| --- | --- | --- |
| Known regression found | 4 of 15 | 10 of 15 |
| Clean change, nothing raised | 6 of 6 | 5 of 6 |
| Announced change, nothing else raised | 2 of 3 | 2 of 3 |
| **Right** | **12 of 24** | **17 of 24** |

Earlier scorings of the rebuilt agent gave 13, 13, 15 and 16 of 24. Which free models answer changes from day to day, so expect a few
cases of difference between runs. Of the 5 regressions it didn't get right, it never hit the break in 2. In the other 3 it hit the break,
but filed it under small or announced differences.
The clean change that raised an alarm fails only with a made-up parser object. The announced change that counts as wrong raised a real
defect: a new option of the library failed on every use.

### Against a plain AI reviewer

The same pull requests and the first of our free models (Gemini 3.5 Flash-Lite, January 1), but one question and nothing run: "which
changes does the text not announce?" We asked it twice: once to report only what it's sure of, once to report whatever is most likely.
Its examples were then run, to grade it. One that didn't work went back once with the error. In the careful round two still didn't show
what they meant, and we corrected them by hand in its favour.

| | Plain, careful | Plain, bold | Two Ravens |
| --- | --- | --- | --- |
| Known regression found | 4 of 15 | 5 of 15 | 10 of 15 |
| Clean change, nothing raised | 5 of 6 | 3 of 6 | 5 of 6 |
| Announced change, nothing else raised | 2 of 3 | 0 of 3 | 2 of 3 |
| **Right** | **11 of 24** | **8 of 24** | **17 of 24** |

It asks one question where Two Ravens asks dozens, so it's far cheaper. And it found one regression that Two Ravens filed under small
differences. These are the development cases, so the comparison flatters Two Ravens. `node src/plain.ts` repeats it, `--bold` the second version.

## Limits

- Python only, and only what can run without a network, a database or a compiler.
- It proves that behaviour changed, not that the change is wrong.
- "Nothing else found" covers what was tried. It can't prove that nothing else changed.
- Which promise covers a change is the model's judgement, by majority of three votes. The results under it are not.
- The code under test shares a process with the runner, so code written to cheat could fake a result.

## Tests

```bash
npm test          # needs Docker, no API key
npm run blind     # real pull requests with a known answer, without telling the agents. Needs an API key
```

[How the blind test set was built](testset/README.md)

## What was built when

Everything here was started on December 23, 2026, during the event. Five of the test pull requests come from Night Crew, our
project for another hackathon (December 17 to 23, 2026).

## Others who work on this

- Meta's [just-in-time catching tests](https://arxiv.org/abs/2601.22832), [Testora](https://arxiv.org/abs/2503.18597) and
  [DiffTestGen](https://arxiv.org/abs/2607.16024) also run old and new code to find regressions. Two Ravens borrows the idea
  and adds the description: it checks the promises one by one and shows what they leave out.
- [twinrun](https://github.com/lakshanmuruganandam/twinrun) compares two versions of Python functions on generated inputs,
  without a model. [CounterProof](https://github.com/hippoley/CounterProof) checks claims about a pull request by replaying evidence.

Fonts: Schibsted Grotesk and JetBrains Mono, both under the [SIL Open Font License](web/fonts/OFL.txt). The pixel ravens are our own.
