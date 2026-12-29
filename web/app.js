// The report page. It draws what the server says about a check: events that arrive live, or a recording of them.
import { commentOf, sectionOf } from "./comment.js";
import { EFFECT_OF, PROMISES, SEARCHES, foldName, isDifferent, layout, markAt, marksOf, ownersFrom, ownersOf, pathOf, searchOf, subjectOf } from "./marks.js";
import { createRavens } from "./ravens.js";
import { callsOf, rowsOf } from "./values.js";

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (name in node && !name.startsWith("aria-")) node[name] = value;
    else node.setAttribute(name, value === true ? "" : value);
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return node;
};
const fmt = (n) => n.toLocaleString("en-US");
const count = (n, one, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;
const cut = (text, length) => (text.length <= length ? text : `${text.slice(0, length)}…`);
/** Long names may break after a dot or an underscore instead of anywhere. */
const soft = (text) => text.split(/(?<=[._/])(?=\w)/).flatMap((part, i) => (i > 0 ? [el("wbr"), part] : [part]));
const oneLine = (text) => text.replace(/\s+/g, " ").trim();
const sentence = (list) => (list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`);

const STEPS = {
  environment: "made to run", context: "code read", "huginn-values": "odd values", "huginn-removed": "removed lines", "huginn-sizes": "sizes", "huginn-state": "state", "huginn-mixes": "combinations", "huginn-texts": "text",
  "muninn-reads": "text read", "muninn-promises": "promises", flight: "first flight", "huginn-closer": "closer look", "second-flight": "second flight", settle: "confirmed", "muninn-fit": "three votes", evidence: "scripts", "muninn-judge": "judged", report: "report",
};
const KIND = {
  ".": "Same result in both versions", r: "The same, but rounded differently", m: "The same, but worded differently", b: "Breaks in the new version", h: "Never finishes in the new version", l: "Loses part of the result", v: "Gives a different result",
  a: "Has something more in the result", o: "Comes in a different order", s: "Comes in a different form", e: "Has a different side effect", t: "Raises a different error", w: "Works now, it raised an error before",
};
const PROMISE = { kept: "kept", broken: "not true", "not shown": "not shown" };
const DECIDED = { comment: "in the comment", intended: "intended", skip: "skipped" };
const KEYS = [["C", "", "Comment on the finding"], ["I", "", "Mark it as intended"], ["S", "", "Skip it"], ["U", "", "Undo"], ["J", "K", "Next or previous finding"], ["←", "→", "Move along its marks"], ["1", "9", "Open a finding or promise"], ["R", "", "Carry on, or check again"], ["T", "", "Light or dark"], ["/", "", "Type a pull request"], ["?", "", "Show or hide this list"]];
const SECONDS = 5; // to undo before anything leaves this page

const strip = $("strip");
const ravens = createRavens({ strip, caption: $("caption") });

// ---------- everything about the check on screen ----------
const blank = () => ({
  start: undefined, trials: new Map(), back: new Map(), steps: new Map(), workers: [], log: [], claims: undefined, settled: [], report: undefined, decided: undefined, diff: "",
  pid: undefined, caughtUp: false, expecting: 0, failed: undefined, rows: 5, follow: undefined, followAt: 0, huginn: undefined,
  marks: marksOf(new Map()), of: new Map(), place: undefined,
  sel: undefined, cur: -1, hover: -1, peek: 0, seen: false, tab: "result", example: 0, whole: new Set(), writing: false,
  choices: new Map(), order: [], reasons: new Map(), drafts: new Map(), links: undefined, send: undefined, message: "", copied: "",
});
let S = blank();
let earlier = [];
let replaying;

function phase() {
  if (!S.start) return "home";
  if (S.report) return "done";
  if (S.pid || S.expecting > Date.now()) return "running";
  if (!S.caughtUp) return "opening";
  return S.failed ? "failed" : "stopped";
}
const surprises = () => S.report?.surprises ?? [];
const tested = () => (S.report?.promises ?? []).filter(({ kind }) => kind !== "untestable");
/** Findings first, then promises: the order of the lists, of the number keys and of J and K. */
const items = () => [...surprises().map(({ id }) => ({ kind: "finding", id })), ...tested().map(({ id }) => ({ kind: "promise", id }))];
const ownerOf = (sel) => (sel?.kind === "finding" ? sel.id : sel?.kind === "promise" ? -sel.id : 0);
const marksOfSelection = () => S.of.get(ownerOf(S.sel)) ?? [];
const isOver = () => Boolean(S.decided) || ["sending", "sent"].includes(S.send?.state);
const undecided = () => surprises().filter(({ id }) => !S.choices.has(id));
const decisions = (how) => [...S.choices].filter(([, choice]) => choice === how).map(([id]) => id);
const pullNumber = () => /\/pull\/(\d+)/.exec(S.start?.pull ?? "")?.[1];

/** Decisions survive a reload, until they are sent. */
const shelf = () => `two-ravens-${S.start?.id}`;
function remember() {
  try {
    if (S.choices.size > 0 && !isOver()) localStorage.setItem(shelf(), JSON.stringify({ choices: [...S.choices], reasons: [...S.reasons], drafts: [...S.drafts] }));
    else localStorage.removeItem(shelf());
  } catch {}
}

// ---------- what the check reports ----------
function note(key, left, right = "", seen = false) {
  const known = S.log.find((line) => line.key === key);
  if (known) Object.assign(known, { left, right, seen });
  else S.log.push({ key, left, right, seen });
}

function happen(event) {
  switch (event.type) {
    case "worker":
      S.workers.push({ pid: event.pid, kept: event.kept.length });
      S.failed = undefined;
      for (const step of event.kept) S.steps.set(step, "kept");
      if (event.resumed) note(`worker ${event.pid}`, `carried on as process ${event.pid}`, `${count(event.kept.length, "step")} read back from disk`, true);
      break;
    case "say": note(`say ${event.text}`, event.text); break;
    case "context": S.diff = event.diff ?? ""; break;
    case "bird": {
      const search = SEARCHES.findIndex(({ id }) => id === event.bird);
      S.back.set(search, event.trials.length);
      S.huginn = search;
      note(event.bird, SEARCHES[search]?.name ?? event.angle, `${count(event.trials.length, "trial")} written`);
      break;
    }
    case "promises": S.claims = event.claims; note("promises", "the pull request’s own words", count(event.claims.length, "claim")); break;
    case "trials": for (const { id, name, code } of event.trials) S.trials.set(id, { name, code, marks: "", examples: [] }); break;
    case "inputs": {
      const trial = S.trials.get(event.trial);
      if (!trial) break;
      trial.marks += event.marks;
      say(event.trial, trial);
      const now = performance.now();
      if (searchOf(trial.name) !== PROMISES && (S.follow === event.trial || now - S.followAt > 500)) [S.follow, S.followAt] = [event.trial, now];
      break;
    }
    case "flight":
      // Complete on its own, so that a check read back from disk has its marks too.
      for (const { trial, name, code, marks, differences, problem } of event.reports) {
        const known = S.trials.get(trial);
        S.trials.set(trial, { name: name ?? known?.name ?? "", code: code ?? known?.code ?? "", marks: marks ?? known?.marks ?? "", examples: differences ?? [], problem });
      }
      break;
    case "confirmed": note("confirmed", "run again, to be sure", `${event.confirmed} of ${count(event.of, "kind")} of difference came back`, true); break;
    case "settled": S.settled = event.differences; break;
    case "wording": note(`wording ${event.sentence}`, `a title that said too much: ${event.sentence}`, "code wrote another"); break;
    case "step": S.steps.set(event.step, event.state === "started" ? S.steps.get(event.step) ?? "started" : event.state); break;
    case "failed": S.failed = event.text; if (S.send?.state === "sending") S.send = { state: "error", text: event.text }; break;
    case "report": Object.assign(S, { report: complete(event.report), links: event.links }); break;
    case "decided": S.decided = event; S.send = { state: "sent" }; remember(); break;
  }
}
/** Checks that were saved by an earlier version lack some fields. */
function complete(report) {
  const evidence = (one) => one && { count: 1, also: [], checked: false, script: "", ...one };
  return { minor: [], unreached: [], skipped: 0, ...report, surprises: report.surprises.map((one) => ({ ...one, evidence: evidence(one.evidence) })), promises: report.promises.map((one) => ({ ...one, evidence: evidence(one.evidence) })) };
}
function say(id, { name, marks }) {
  const different = [...marks].filter(isDifferent).length;
  note(`trial ${id}`, `${SEARCHES[searchOf(name)].name}: ${subjectOf(name)}`, different > 0 ? `${fmt(different)} of ${fmt(marks.length)} different` : `${fmt(marks.length)} the same`, different > 0);
}

// ---------- drawing ----------
/** Puts new children in a place, only when `key` says that something changed. The focus stays on the button with the same name. */
function fill(node, key, children) {
  if (node.filled === key) return;
  node.filled = key;
  const focused = node.contains(document.activeElement) ? document.activeElement.dataset.k : undefined;
  node.replaceChildren(...children().flat().filter(Boolean));
  if (focused) [...node.querySelectorAll("[data-k]")].find((one) => one.dataset.k === focused)?.focus({ preventScroll: true });
}
const button = (label, k, onclick, more = {}) => {
  const node = el("button", { type: "button", onclick, ...more }, label);
  node.dataset.k = k;
  return node;
};

const dirty = new Set();
let frame = 0;
/** data: new events. marks: other colours or places. view: other words. */
function refresh(...what) {
  for (const one of what) dirty.add(one);
  frame ||= requestAnimationFrame(update);
}
function update() {
  frame = 0;
  const now = phase();
  if (dirty.has("data")) derive(now);
  if (dirty.has("data") || dirty.has("marks")) drawMarks();
  if (dirty.has("data") || dirty.has("marks") || dirty.has("view")) {
    drawHeader(now);
    drawLegend(now);
    drawLists(now);
    drawEvidence(now);
    drawDetails(now);
    drawFooter(now);
  }
  drawHere(now);
  dirty.clear();
  if (document.activeElement === document.body && document.hasFocus()) $("page").focus({ preventScroll: true });
}

/** What follows from the events: which mark belongs where, and what is open first. */
function derive(now) {
  S.marks = marksOf(S.trials, S.report ? (S.links ? ownersFrom(S.links) : ownersOf(S.report, S.settled, S.trials)) : undefined);
  S.of = new Map();
  S.marks.owner.forEach((owner, i) => {
    if (!S.of.has(owner)) S.of.set(owner, []);
    S.of.get(owner).push(i);
  });
  S.of.delete(0); // the inputs that belong to nothing
  arrange(now);
  if (now === "done" && !S.sel) {
    const [first] = undecided();
    if (first && !S.decided) choose({ kind: "finding", id: first.id });
    else S.sel = surprises().length > 0 ? { kind: "done" } : { kind: "nothing" };
  }
}
function arrange(now = phase()) {
  const live = now === "running" || now === "stopped" || now === "failed";
  S.place = layout(S.marks, strip.clientWidth, { live, rows: live ? S.rows : 5 });
  if (live) S.rows = S.place.rows;
}

/** The first line is the title. A merge commit has it below its own. */
function titleOf({ description, title }) {
  const lines = description.split("\n").map((line) => line.trim()).filter(Boolean);
  return (/^Merge (pull request|branch) /.test(lines[0] ?? "") && lines[1]) || lines[0] || title;
}
function drawHeader(now) {
  const { start } = S;
  $("check").textContent = now === "running" ? "Stop" : "Check it";
  $("check").disabled = Boolean(replaying) || Boolean(S.starting);
  $("theme").textContent = document.documentElement.className === "dark" ? "Light" : "Dark";
  document.title = start ? `${start.title}, Two Ravens` : "Two Ravens";
  const [title = "", place = "", by = ""] = start ? [titleOf(start), start.pull ? `${start.pull.split("/").slice(3, 5).join("/")}, pull request ${pullNumber()}` : start.title, start.author ? ` by ${start.author}` : ""] : [];
  fill($("where"), `${place}${by}`, () => (start?.pull ? [el("a", { href: start.pull, textContent: place }), by] : [place]));
  $("where").hidden = !start;
  $("title").textContent = start ? cut(title, 180) : "Coding agents write confident pull requests.";
  $("title").parentElement.classList.toggle("long", title.length > 64);
  $("verdict").textContent = {
    home: "Does this one do what it says, and nothing else?", opening: "Opening the check.", running: "Looking for what it doesn’t mention.", failed: "The check couldn’t finish.",
    stopped: S.marks.n > 0 ? `Stopped early, after ${count(S.marks.n, "input")}.` : "Stopped early, before the first input.", done: S.report?.headline.replaceAll("'", "’"),
  }[now];
}

function drawLegend(now) {
  const { letters, owner, n } = S.marks;
  const sum = { same: 0, nearly: 0, kept: 0, red: 0, open: 0 };
  for (let i = 0; i < n; i++) sum[isDifferent(letters[i]) ? (owner[i] > 0 ? "red" : owner[i] < 0 ? "kept" : "open") : letters[i] === "." ? "same" : "nearly"]++;
  const all = S.report?.counts.inputs ?? n;
  const sign = (kind) => {
    const svg = `<svg width="16" height="12" aria-hidden="true"><path ${kind === "short" ? 'class="short" d="M2 5v4M6 3v4M10 5v4M14 3v4"' : `style="stroke:var(--${kind})" d="M2.5 1v10M6.5 1v10M10.5 1v10M14.5 1v10"`}/></svg>`;
    return document.createRange().createContextualFragment(svg);
  };
  const line = (kind, number, text) => [sign(kind), el("div", { className: "n", textContent: fmt(number) }), el("div", { textContent: text })];
  const done = Boolean(S.report);
  fill($("legend"), JSON.stringify([now, all, sum]), () => (all === 0 ? [] : [
    el("div", { className: "all", textContent: done ? `${count(all, "input")}, each run on both versions` : `${count(all, "input")} so far, each run on both versions` }),
    ...(n === 0 ? [] : [
      ...line("short", sum.same + sum.nearly, sum.nearly > 0 ? `the same, ${fmt(sum.nearly)} of them nearly` : "the same"),
      ...(done ? [...line("gold", sum.kept, "different, as promised"), ...line("red", sum.red, "different, not mentioned")] : []),
      ...(sum.open > 0 || !done ? line("mark", sum.open, done ? "different, not sorted" : "different, not sorted yet") : []),
    ]),
  ]));
}

function drawMarks() {
  const { place, marks } = S;
  const { letters, owner } = marks;
  const lit = S.peek || ownerOf(S.sel);
  const height = Math.max(place.height, 1);
  strip.classList.toggle("dense", place.cell !== 4);
  strip.classList.toggle("calm", marks.n === 0);
  strip.style.paddingBottom = place.wide ? `${8 + place.lines * 20}px` : "0";
  $("marks").setAttribute("height", height);
  $("reader").style.height = document.querySelector(".ring").style.height = `${height}px`;
  $("reader").max = Math.max(0, marks.n - 1);
  $("reader").disabled = marks.n === 0;
  const path = (id, tall, wanted) => {
    const d = pathOf(marks, place, tall, wanted);
    if ($(id).getAttribute("d") !== d) $(id).setAttribute("d", d);
  };
  const open = (i) => owner[i] > 0 && !S.choices.has(owner[i]) && !S.decided;
  path("same", false, (i) => !isDifferent(letters[i]));
  path("unsorted", true, (i) => owner[i] === 0 && isDifferent(letters[i]));
  path("gold", true, (i) => owner[i] < 0);
  path("decided-marks", true, (i) => owner[i] > 0 && !open(i));
  path("others", true, (i) => open(i) && lit > 0 && owner[i] !== lit);
  path("lit", true, (i) => open(i) && (lit <= 0 || owner[i] === lit));
  const live = !S.report;
  fill($("labels"), JSON.stringify([place.width, place.height, place.lines, place.wide, place.at.map(({ group, x, y }) => [group.at, group.n, x, y]), live]), () => place.at.map(({ group, x, y }) => {
    const number = group.n > 0 ? fmt(group.n) : S.back.has(group.at) ? count(S.back.get(group.at), "trial") : "";
    const label = el("div", {}, place.lines === 3 ? foldName(group.name).flatMap((part, i) => (i > 0 ? [el("br"), part] : [part])) : group.name, place.lines > 1 ? el("br") : " ", el("span", { textContent: number }));
    Object.assign(label.style, { left: `${x}px`, top: `${place.wide ? 76 + place.height + 6 : 76 + y - 23}px` });
    return label;
  }));
}

/** What a mark is, in two lines. What went in is only known for the examples, so it says "for example". */
function wordsFor(i) {
  const letter = S.marks.letters[i];
  const trial = S.trials.get(S.marks.trialOf[i]);
  const example = isDifferent(letter) ? trial.examples.find(({ effect }) => effect === EFFECT_OF[letter]) : undefined;
  const owner = S.marks.owner[i];
  return [oneLine(subjectOf(trial.name)), `${KIND[letter]}${example ? `, for example ${oneLine(cut(example.x, 70))}` : ""}`, owner > 0 ? "red" : owner < 0 ? "gold" : "muted"];
}

/** The mark that is being looked at, the words about it, and the ravens over it. */
function drawHere(now) {
  const { place, marks } = S;
  if (!place) return;
  const at = S.hover >= 0 ? S.hover : S.cur;
  const resting = now === "running" || at < 0 || at >= marks.n;
  const [x, y] = resting ? [0, 0] : [place.X[at] + 0.5, place.Y[at]];
  const half = place.cell === 4 ? 5 : 4;
  $("gaze").setAttribute("d", resting || !place.wide ? "" : `M${x} 1V${Math.max(1, y - 9)}`);
  $("here").setAttribute("d", resting || (S.hover < 0 && S.sel?.kind === "done") ? "" : `M${x - half} ${y - place.row / 2 - 2}h${half * 2}v${place.row + 4}h-${half * 2}z`);
  const words = now === "home" ? ["Paste a link to a Python pull request on GitHub.", "The ravens run the old and the new code, and compare.", "muted"]
    : now === "running" || marks.n === 0 || at >= marks.n ? ["", "", "muted"]
    : (S.hover < 0 && !S.seen) || at < 0 ? ["Each mark is one input, run on both versions.", "Point at one, or drag across, to see what was tried.", "muted"] : wordsFor(at);
  for (const box of [$("caption"), $("below")]) {
    box.children[0].textContent = words[0];
    box.children[1].textContent = words[1];
    box.children[1].className = words[2];
  }
  if (at >= 0 && at < marks.n) {
    $("reader").value = at;
    $("reader").setAttribute("aria-valuetext", wordsFor(at).slice(0, 2).join(". "));
  }
  fly(now, at);
}

function fly(now, at) {
  const { place, marks } = S;
  const inPromises = (i) => i >= marks.groups[PROMISES].from && marks.groups[PROMISES].n > 0;
  const home = place.at.find(({ group }) => group.at === PROMISES);
  let muninn = home && place.wide ? home.x + place.cell : place.width - 44;
  let { perch = 60 } = S;
  if (now === "running") {
    const trial = S.trials.get(S.follow);
    const idle = performance.now() - S.followAt;
    if (trial?.marks && idle < 700) {
      const { from, trials } = marks.groups[searchOf(trial.name)];
      const before = trials.slice(0, trials.indexOf(S.follow) + 1).reduce((sum, id) => sum + S.trials.get(id).marks.length, 0);
      S.perch = place.X[from + before - 1];
      setTimeout(() => refresh("here"), 720 - idle);
      return ravens.hunt(place.wide ? S.perch : Math.max(36, Math.min(S.perch, place.width - 130)));
    }
    const search = place.at.find(({ group }) => group.at === S.huginn);
    if (marks.n === 0 && search && search.group.at !== PROMISES) perch = search.x + 30;
  } else if (at >= 0 && at < marks.n) {
    if (inPromises(at)) muninn = place.X[at];
    else perch = place.X[at];
  }
  if (!place.wide) [muninn, perch] = [place.width - 44, Math.max(36, Math.min(perch, place.width - 130))];
  // Two ravens need room for two.
  else if (Math.abs(muninn - perch) < 80 && !(at >= 0 && at < marks.n && inPromises(at))) muninn = perch + 80 < place.width - 16 ? perch + 80 : perch - 100;
  S.perch = perch;
  // At the first mark the tail would stick out of the page.
  if (place.wide) perch = Math.max(perch, 34 - strip.getBoundingClientRect().left);
  ravens.free = S.hover < 0 && now !== "running";
  ravens.aim(perch, muninn, place.width);
}

// ---------- the two lists ----------
function statusOf(id) {
  if (S.decided) return S.decided.body?.includes(`### ${surprises().find((one) => one.id === id).title.replace(/[\r\n]+/g, " ").replace(/([\\*_[\]<>|])/g, "\\$1")}`) ? (S.decided.link ? "comment posted" : "in the comment") : DECIDED[S.choices.get(id)] ?? "decided";
  const choice = S.choices.get(id);
  if (choice === "comment" && S.send?.state === "waiting") return S.start.pull ? `posting in ${S.send.left} s` : `saving in ${S.send.left} s`;
  return DECIDED[choice] ?? "to decide";
}
const promiseStatus = ({ kind, verdict }) => (kind === "keeps" && verdict === "kept" ? "holds so far" : kind === "keeps" && verdict === "not shown" ? "unclear" : PROMISE[verdict]);
const isSelected = ({ kind, id }) => S.sel?.kind === kind && S.sel.id === id;

/** All marks that belong to it. Without a record of them, the inputs of the example's own trial. */
const inputsOf = (owner, evidence) => S.of.get(owner)?.length ?? evidence.count;
function drawLists(now) {
  const row = (item, key, title, inputs, status, tone) => {
    const on = isSelected(item);
    const node = button("", `row ${item.kind} ${item.id}`, () => open(item), { className: `row${on ? " on" : ""}`, "aria-pressed": String(on) });
    node.onpointerenter = () => peek(ownerOf(item));
    node.onpointerleave = () => peek(0);
    node.append(el("span", { className: "key", textContent: key <= 9 ? key : "" }), el("span", { className: "what" }, soft(title)), el("span", { className: "state" }, el("span", { textContent: inputs }), el("span", { className: tone, textContent: status })));
    return node;
  };
  const found = surprises().map(({ id, title, evidence }, i) => [{ kind: "finding", id }, i + 1, title, count(inputsOf(id, evidence), "input"), statusOf(id), S.choices.has(id) || S.decided ? "" : "red"]);
  const empty = now === "done" ? "Nothing, in what was tried." : now === "running" || now === "opening" ? "Nothing sorted yet." : now === "home" ? "Huginn looks for changes that the text leaves out." : "Nothing sorted before it stopped.";
  fill($("findings"), JSON.stringify([found, S.sel, empty]), () => (found.length > 0 ? found.map((one) => row(...one)) : [el("div", { className: "empty", textContent: empty })]));

  const promises = tested().map((claim, i) => [{ kind: "promise", id: claim.id }, found.length + i + 1, `“${claim.quote}”`, claim.evidence && claim.kind === "changes" ? count(inputsOf(-claim.id, claim.evidence), "input") : "", promiseStatus(claim), claim.verdict === "kept" ? "gold" : ""]);
  const claims = S.report ? [] : (S.claims ?? []).filter(({ kind }) => kind !== "untestable");
  const rest = (S.report?.promises ?? S.claims ?? []).filter(({ kind }) => kind === "untestable");
  const waiting = now === "done" ? "It promises nothing about behaviour." : now === "home" ? "Muninn checks every promise in the text." : now === "running" || now === "opening" ? "Reading the pull request." : "Not finished.";
  fill($("promises"), JSON.stringify([promises, claims, rest.length, S.sel, waiting, now]), () => [
    ...promises.map((one) => row(...one)),
    ...claims.map(({ quote }) => el("div", { className: "empty" }, el("div", { textContent: `“${quote}”` }), el("div", { textContent: now === "running" ? "being tested" : "not finished" }))),
    promises.length + claims.length === 0 ? el("div", { className: "empty", textContent: rest.length > 0 ? "It promises nothing that running it could show." : waiting }) : null,
    rest.length > 0 ? el("div", { className: "empty", textContent: `Can’t be shown by running it: ${sentence(rest.map(({ quote }) => `“${cut(quote, 90)}”`))}` }) : null,
  ]);
}

// ---------- the evidence ----------
function drawEvidence(now) {
  const { sel } = S;
  const [key, make] = now === "home" ? [JSON.stringify(earlier), paneHome]
    : now === "opening" ? ["opening", () => []]
    : now === "running" ? [JSON.stringify(S.log.slice(-11)), paneLog]
    : now === "stopped" || now === "failed" ? [JSON.stringify([now, S.failed, [...S.steps]]), () => paneStopped(now)]
    : sel?.kind === "done" ? [JSON.stringify(["done", [...S.choices], S.decided, S.send?.state, S.send?.text, S.copied]), paneDone]
    : sel?.kind === "nothing" ? ["nothing", paneNothing]
    : [JSON.stringify([sel, S.tab, S.example, S.writing, S.copied, [...S.whole], sel?.kind === "mark" ? S.cur : 0, S.writing ? [...S.choices] : 0]), sel?.kind === "mark" ? paneMark : paneItem];
  fill($("evidence"), `${S.start?.id} ${key}`, make);
}

const heading = (text) => el("h3", {}, soft(text));
const why = (text) => el("p", { className: "why", textContent: text });
const small = (text) => el("p", { className: "note", textContent: text });

function paneLog() {
  const lines = S.log.slice(-11);
  return [el("div", { className: "log", "aria-live": "off" }, lines.map(({ left, right, seen }) => el("div", { className: seen ? "seen" : "" }, el("span", { textContent: `>>> ${oneLine(left)}` }), el("span", { textContent: right }))))];
}

function paneHome() {
  if (earlier.length === 0) return [heading("Nothing checked yet."), why("The first check of a project takes two or three minutes. Most of that is the agents writing their trials.")];
  return [heading("Earlier checks"), el("div", { className: "lines" }, earlier.slice(0, 7).map(({ id, title, headline, running }) => button([el("span", { textContent: title }), el("span", { className: "muted", textContent: running ? "running now" : headline?.replaceAll("'", "’") ?? "stopped early" })], `past ${id}`, () => show(id))))];
}

const finished = () => Object.keys(STEPS).filter((step) => ["saved", "kept"].includes(S.steps.get(step)));
function paneStopped(now) {
  const done = finished();
  return [
    heading(now === "failed" ? "What went wrong" : "Nothing is lost."),
    why(now === "failed" ? S.failed : "The process was ended the hard way, without a warning. Every finished step was already on disk, so it carries on right there and does nothing twice."),
    done.length > 0 ? small(`${count(done.length, "finished step")} on disk:`) : small("No step was finished yet, so it starts from the beginning."),
    done.length > 0 ? el("div", { className: "steps" }, done.map((step) => el("div", { textContent: STEPS[step] }))) : null,
  ];
}

function paneNothing() {
  const { counts, unreached, skipped } = S.report;
  const changed = counts.changed ?? [...S.marks.letters].filter(isDifferent).length;
  return [
    heading("Nothing found in what was tried."),
    why(counts.inputs === 0 ? "No input could run the change, so this says nothing about it." : changed > 0 ? `${count(counts.inputs, "input")} ran on both versions. ${fmt(changed)} came out different, and the kinds of difference among them fit what the pull request promises or are small.` : `${count(counts.inputs, "input")} ran on both versions, and every one of them came out the same.`),
    why("That covers what was tried. It can’t prove that nothing else changed."),
    unreached.length > 0 ? small(`No input ran ${unreached.length === 1 ? "this changed line" : "these changed lines"}: ${unreached.join(", ")}.`) : null,
    skipped > 0 ? small(`${count(skipped, "more kind")} of difference ${skipped === 1 ? "was" : "were"} seen but not looked at closely, because there were too many.`) : null,
  ];
}

/** Before and after, one row for each part of the result. `tone` colours what changed in the new version. */
function sides(before, after, script, tone) {
  const [old, now] = rowsOf(before, after, script);
  const { baseSha, headSha } = S.report ?? S.start;
  // The same parts on both sides stand next to each other.
  const even = old.length === now.length;
  const side = (name, sha, rows, ink) => el("div", { className: `side${even ? " even" : ""}`, style: even ? `grid-row:span ${rows.length + 1}` : "" },
    el("div", { className: "which" }, el("b", { textContent: name }), " ", el("span", { className: "muted", textContent: sha.slice(0, 7) })),
    rows.flatMap(({ label, text, changed }, i) => {
      const key = `${name} ${i}`;
      const long = text.length > 260;
      return [
        el("div", { className: "label", title: label }, soft(cut(oneLine(label), 40))),
        el("div", { className: `value ${changed ? ink : "muted"}` }, long && !S.whole.has(key) ? `${text.slice(0, 200)}…` : text, long ? el("div", {}, button(S.whole.has(key) ? "Show less" : `Show all ${fmt(text.length)} characters`, key, () => { S.whole[S.whole.has(key) ? "delete" : "add"](key); refresh("view"); }, { className: "link" })) : null),
      ];
    }));
  return el("div", { className: "sides" }, side("before", baseSha, old, ""), side("after", headSha, now, tone));
}
const calls = (lines) => el("code", { className: "call" }, lines.map((line) => el("div", {}, el("span", { className: "muted", textContent: ">>> " }), line)));

function tabs(names) {
  if (!names.some(([id]) => id === S.tab)) S.tab = "result";
  return el("div", { className: "tabs" }, names.map(([id, name]) => button(el("span", { textContent: name }), `tab ${id}`, () => { Object.assign(S, { tab: id, writing: false, copied: "" }); refresh("view"); }, { className: `tab${S.tab === id ? " on" : ""}`, "aria-pressed": String(S.tab === id) })));
}
const copyButton = (label, text) => button(S.copied === "yes" ? "Copied" : S.copied === "no" ? "Copying is blocked here" : label, "copy", () => copy(text()), { className: "btn" });
const scriptTab = (words, script) => [el("div", { className: "between" }, el("span", { className: "muted", textContent: words }), copyButton("Copy script", () => script)), el("pre", { tabIndex: 0, textContent: script.trim() })];

function diffTab() {
  const lines = S.diff.split("\n").filter((line) => !/^(diff --git|index |--- |new file|deleted file|similarity|old mode|new mode)/.test(line));
  return [
    small("Everything the pull request changes in the code. The check doesn’t record which of these lines is behind a finding."),
    el("div", { className: "diff", tabIndex: 0 }, lines.map((line) => el("div", { className: line.startsWith("+++") ? "file" : /^[+]/.test(line) ? "put" : "", textContent: line.replace(/^\+\+\+ (b\/)?/, "").replace(/^@@ (.*?) @@.*/, "$1") || " " }))),
  ];
}

function paneItem() {
  const finding = S.sel.kind === "finding" ? surprises().find(({ id }) => id === S.sel.id) : undefined;
  const claim = finding ? undefined : tested().find(({ id }) => id === S.sel.id);
  const { evidence } = finding ?? claim;
  const top = finding ? [heading(finding.title), finding.decision ? why(`You decided earlier: ${finding.decision}`) : null, finding.why ? why(finding.why) : null] : [heading(`“${claim.quote}”`), why(promiseWords(claim))];
  const bar = tabs([["result", "Result"], evidence ? ["script", "Script"] : undefined, S.diff ? ["change", "Code change"] : undefined].filter(Boolean));
  if (S.tab === "change") return [bar, ...top, ...diffTab()];
  if (S.tab === "script") return [bar, ...top, ...scriptTab(evidence.checked ? "Ran on both versions. This is all of it." : "The trial. It ran on both versions with many inputs.", evidence.script)];
  const twin = claim?.kind === "keeps" && evidence;
  const marked = marksOfSelection().length;
  return [
    bar, ...top,
    evidence ? el("div", { className: "between" }, calls(evidence.checked ? callsOf(evidence.script) : [`x = ${evidence.x}`])) : null,
    evidence ? sides(evidence.old, evidence.new, evidence.script, finding || twin ? "red" : "gold") : null,
    evidence ? small(proofWords(finding, evidence)) : null,
    evidence?.also.length > 0 ? small(`Also for ${sentence(evidence.also.slice(0, 3).map((x) => oneLine(cut(x, 90))))}.`) : null,
    evidence && !twin && marked === 0 ? small("Which marks belong to it isn’t recorded, so none light up.") : null,
    ...(S.writing ? draft() : []),
  ];
}
function promiseWords({ kind, verdict, says, why: reason }) {
  if (kind === "keeps") return verdict === "kept" ? "It promises that nothing changes. No input showed otherwise." : reason || "It promises that nothing changes.";
  return `${/[.!?]$/.test(says) ? says : `${says}.`} ${verdict === "kept" ? "These results show it." : reason || "No input showed this difference."}`;
}
function proofWords(finding, { checked }) {
  const ran = checked ? "The same script ran on both versions." : "The trial ran on both versions with this input.";
  const title = { supported: " Future AGI checked this title against the results.", replaced: " The agent’s own title said something else than the results, so code wrote this one.", unchecked: " Nobody checked this title against the results." }[finding?.wording] ?? "";
  return ran + title;
}

function paneMark() {
  const { letters, trialOf, groups, n } = S.marks;
  const letter = letters[S.cur];
  const trial = S.trials.get(trialOf[S.cur]);
  const group = groups.findLast(({ from, n: size }) => size > 0 && from <= S.cur);
  const place = `Input ${fmt(S.cur + 1)} of ${fmt(n)}, from “${group.name}”.`;
  const different = isDifferent(letter);
  const examples = trial.examples.filter(({ effect }) => effect === EFFECT_OF[letter]);
  const example = examples[S.example % Math.max(1, examples.length)];
  const top = different ? [heading(KIND[letter]), why(`${place} It isn’t sorted: ${S.links ? "its kind of difference was judged small, or wasn’t clearly one finding or promise." : "this check didn’t record which finding or promise it belongs to."}`)] : [heading(letter === "." ? "The same in both versions" : KIND[letter]), why(`${place} There is nothing to decide here.`)];
  const bar = tabs([["result", "Result"], ["script", "Script"]]);
  if (S.tab === "script") return [bar, ...top, ...scriptTab(`The trial it belongs to: ${oneLine(subjectOf(trial.name))}.`, trial.code)];
  const step = (by, label, d) => button(document.createRange().createContextualFragment(`<svg width="8" height="14" aria-hidden="true"><path d="${d}"/></svg>`), label, () => { S.example = (S.example + by + examples.length) % examples.length; refresh("view"); }, { className: "btn", "aria-label": label });
  return [
    bar, ...top,
    small(`Its trial: ${oneLine(subjectOf(trial.name))}.`),
    example ? el("div", { className: "between" }, calls([`x = ${example.x}`]), examples.length > 1 ? el("div", { className: "pager" }, step(-1, "Previous example", "M7 1L1 7l6 6"), el("span", { textContent: `${(S.example % examples.length) + 1} of ${examples.length}` }), step(1, "Next example", "M1 1l6 6-6 6")) : null) : null,
    example ? sides(example.old, example.new, trial.code, "") : null,
    small(example ? `An example from the same trial. ${count(example.count, "input")} came out like it.` : different ? "No example of this kind was saved." : "What went in and what came out is only saved for inputs that differ."),
  ];
}

const wholeComment = () => commentOf(S.report, decisions("comment"), S.drafts);
function draft() {
  const { id } = S.sel;
  const number = pullNumber();
  const own = sectionOf(surprises().find((one) => one.id === id));
  const text = el("textarea", { className: "draft", id: "draft", rows: 14, spellcheck: false, maxLength: 12_000, value: S.drafts.get(id) ?? own, oninput: ({ target }) => { S.drafts[target.value.trim() && target.value !== own ? "set" : "delete"](id, target.value); } });
  return [
    el("label", { className: "note", id: "draft-name", for: "draft", style: "display:block", textContent: number ? `Comment on pull request ${number}` : "Comment" }),
    text,
    small(number ? `It posts from your GitHub account after your last decision, together with the verdict and the promises. You get ${SECONDS} seconds to undo.` : `There is no pull request to post it on, so it’s saved on this computer after your last decision. You get ${SECONDS} seconds to undo.`),
  ];
}

function paneDone() {
  const list = surprises();
  const { decided, send } = S;
  const line = ({ id, title }) => {
    const asks = S.choices.get(id) === "intended" && !isOver();
    const input = asks ? el("input", { value: S.reasons.get(id) ?? "", placeholder: "Why? It’s remembered for the next check of this project.", "aria-label": `Why is it intended: ${title}`, oninput: (event) => { S.reasons.set(id, event.target.value); remember(); }, onfocus: () => hold(true), onblur: () => hold(false), maxLength: 500 }) : null;
    if (input) input.dataset.k = `reason ${id}`;
    return el("div", {}, el("span", { textContent: title }), el("span", { className: "muted", textContent: S.choices.get(id) === "comment" && !decided ? "in the comment" : statusOf(id) }), input);
  };
  const failed = send?.state === "error" && !decided;
  const paste = decided?.body && !decided.link ? decided.body : !decided && decisions("comment").length > 0 ? wholeComment() : undefined;
  return [
    heading(failed ? "It couldn’t be sent." : "That’s everything the ravens brought back."),
    failed ? why(send.text) : null,
    decided?.link ? el("p", { className: "why" }, "The comment is posted: ", el("a", { href: decided.link, textContent: decided.link })) : null,
    decided?.remembered > 0 ? why(`${count(decided.remembered, "decision")} remembered for this project.`) : null,
    el("div", { className: "lines" }, list.map(line)),
    paste ? el("p", { className: "note", textContent: decided ? "The comment, saved and not posted:" : failed ? "The comment, to paste it yourself:" : "The whole comment:" }) : null,
    paste ? el("div", { className: "draft", tabIndex: 0, textContent: paste.trim() }) : null,
    el("div", { className: "after" }, paste ? copyButton("Copy comment", () => paste.trim()) : copyButton("Copy summary", () => `${S.start.title}\n${S.report.headline}\n${list.map(({ id, title }) => `- ${title}: ${statusOf(id)}`).join("\n")}`)),
  ];
}

// ---------- below everything ----------
function drawDetails(now) {
  const { report } = S;
  $("details").hidden = !S.start || now === "opening";
  const done = finished();
  const kept = Object.keys(STEPS).filter((step) => S.steps.get(step) === "kept");
  const quiet = SEARCHES.filter((_, at) => S.marks.groups[at].n === 0).map(({ name }) => name);
  const again = S.workers.slice(1);
  const part = (title, text) => (text ? el("div", {}, el("b", { textContent: title }), text) : null);
  const capital = (text) => `${text[0].toUpperCase()}${text.slice(1)}.`;
  fill($("details").lastElementChild, JSON.stringify([now, done, kept, quiet, again, Boolean(report)]), () => [
    part("Saved steps", done.length > 0 ? capital(sentence(done.map((step) => STEPS[step]))) : ""),
    part("Stopped and carried on", again.length > 0 ? again.map(({ pid, kept: steps }, i) => `Process ${S.workers[i].pid} was gone, and process ${pid} went on with ${count(steps, "finished step")} from disk.`).join(" ") : ""),
    part("Searches with nothing to try", report && quiet.length > 0 ? capital(sentence(quiet)) : ""),
    part("Small or unusual differences", report?.minor.length > 0 ? report.minor.map(({ title }) => title).join(". ").concat(".") : ""),
    part("Changed lines that no input ran", report?.unreached.length > 0 ? `${report.unreached.join(", ")}.` : ""),
    part("What this can’t tell you", report ? `It covers what was tried, so it can’t prove that nothing else changed.${report.skipped > 0 ? ` ${count(report.skipped, "more kind")} of difference ${report.skipped === 1 ? "was" : "were"} seen but not looked at closely.` : ""}${report.note ? ` ${report.note}` : ""}` : ""),
  ]);
}

function drawFooter(now) {
  const action = (name, key, go, first) => button(key ? [name, el("kbd", { textContent: key })] : name, `do ${name}`, go, { className: `btn${first ? " pri" : ""}` });
  const saved = `${count(finished().length, "finished step")} ${finished().length === 1 ? "is" : "are"} safe on disk.`;
  const last = S.workers.at(-1)?.pid;
  const { send } = S;
  let words = S.message;
  let more = "";
  let undo = false;
  let actions = [];
  if (replaying) {
    words = now === "done" ? "This is a recording of a real check." : "A recording of a real check. Long waits are cut short.";
    actions = now === "done" ? [action("Play it again", "R", again, true)] : [];
  } else if (now === "home") words ||= "Nothing is posted without you.";
  else if (now === "running") {
    words = `${S.pid ? `Process ${S.pid} is working. ` : ""}${S.marks.n > 0 ? `${count(S.marks.n, "input")} so far.` : "The agents are writing their trials."}`;
    actions = [action("Stop", "", stop)];
  } else if (now === "stopped") {
    words ||= `${last ? `Process ${last}` : "The process"} is gone. ${saved}`;
    actions = [action("Carry on", "R", resume, true)];
  } else if (now === "failed") {
    words ||= saved;
    actions = [action("Try again", "R", resume, true)];
  } else if (now === "done") {
    const mine = S.sel?.kind === "finding" ? S.choices.get(S.sel.id) : undefined;
    const rest = undecided();
    if (S.writing) {
      words = "Edit it as you like. Nothing is posted yet.";
      actions = [action("Cancel", "", () => { S.writing = false; refresh("view"); }), action(pullNumber() ? "Post comment" : "Save comment", /Mac|iP/.test(navigator.platform) ? "⌘ ↵" : "ctrl ↵", () => decide("comment"), true)];
    } else if (send?.state === "waiting") {
      const what = decisions("comment").length > 0 && S.start.pull ? "Your comment goes out" : "Your decisions are saved";
      words = send.hold ? `${what} ${SECONDS} s after you’re done typing.` : `${what} in ${send.left} s.`;
      undo = true;
    } else if (send?.state === "sending") words = "Sending it.";
    else if (send?.state === "error" && !S.decided) {
      words ||= send.text;
      undo = true;
      actions = [action("Try again", "", deliver, true)];
    } else if (!isOver() && S.sel?.kind === "finding" && !mine) {
      actions = [action("Skip", "S", () => decide("skip")), action("Intended", "I", () => decide("intended")), action("Comment", "C", write, true)];
    } else if (!isOver() && rest.length === 0 && S.choices.size > 0) {
      // Decided, but the page was closed or loaded again before anything went out.
      words = "Everything is decided. Nothing is sent yet.";
      undo = true;
      actions = [action(decisions("comment").length > 0 && S.start.pull ? "Post the comment" : "Save the decisions", "", () => { countDown(); refresh("view"); }, true)];
    } else {
      if (mine && !isOver()) actions.push(action("Change decision", "U", () => reopen(S.sel.id)));
      if (rest.length > 0 && !isOver()) {
        const next = surprises().indexOf(rest[0]) + 1;
        actions.push(action(`Go to finding ${next}`, String(next), () => open({ kind: "finding", id: rest[0].id }), true));
      } else actions.push(action("Check another pull request", "/", typeLink, true));
    }
    if (!words) {
      const all = surprises().length;
      words = S.decided ? (S.decided.link ? "The comment is posted." : "Your decisions are saved.") : all === 0 ? "Nothing to decide." : `${S.choices.size} of ${all} decided.`;
      if (all > 0 && !S.decided) more = " Nothing is posted without you.";
    } else if (S.order.length > 0 && !isOver() && !S.writing) undo = true;
  }
  $("say").setAttribute("aria-live", now === "running" || send?.state === "waiting" ? "off" : "polite");
  fill($("say"), JSON.stringify([words, more, undo]), () => [el("span", {}, words, el("span", { className: "big", textContent: more })), undo ? button("Undo", "undo", takeBack, { className: "link" }) : null]);
  fill($("actions"), JSON.stringify([actions.map((one) => [one.className, one.textContent]), S.sel?.id, now]), () => actions);
}

// ---------- looking around ----------
const peek = (owner) => { S.peek = owner; refresh("marks"); };
/** Opens a finding or a promise at its first mark. */
function choose(sel, at) {
  const [first = -1] = S.of.get(ownerOf(sel)) ?? [];
  Object.assign(S, { sel, cur: at ?? first, tab: "result", example: 0, writing: false, copied: "" });
}
function open(item) {
  choose(item);
  S.message = "";
  refresh("marks");
}
function pin(i) {
  const owner = S.marks.owner[i];
  S.seen = true;
  S.message = "";
  if (!S.report) S.cur = i;
  else if (owner && owner === ownerOf(S.sel)) S.cur = i;
  else choose(owner > 0 ? { kind: "finding", id: owner } : owner < 0 ? { kind: "promise", id: -owner } : { kind: "mark" }, i);
  refresh("marks");
}
/** Along the marks of what is open, or along all of them. */
function turn(by) {
  if (S.marks.n === 0 || phase() === "running") return;
  const mine = marksOfSelection();
  if (mine.length > 0) S.cur = mine[(Math.max(0, mine.indexOf(S.cur)) + by + mine.length) % mine.length];
  else if (S.sel?.kind === "mark" || !S.report) return pin(Math.max(0, Math.min(S.marks.n - 1, S.cur + by)));
  S.seen = true;
  refresh("here");
}
function walk(by) {
  const all = items();
  const at = all.findIndex(isSelected);
  if (all.length > 0) open(all[at < 0 ? 0 : (at + by + all.length) % all.length]);
}

let held = false;
const pointed = (event) => {
  const box = strip.getBoundingClientRect();
  return S.place && markAt(S.place, event.clientX - box.left, event.clientY - box.top - 76);
};
strip.addEventListener("pointermove", (event) => {
  if (phase() === "running" || S.marks.n === 0) return;
  const i = pointed(event) ?? -1;
  if (held && i >= 0 && i !== S.cur) pin(i);
  if (i === S.hover) return;
  S.hover = i;
  S.seen ||= i >= 0;
  refresh("here");
});
strip.addEventListener("pointerleave", () => { held = false; S.hover = -1; refresh("here"); });
strip.addEventListener("pointerdown", (event) => {
  if (phase() === "running" || S.marks.n === 0) return;
  const i = pointed(event);
  if (i === undefined) return;
  held = true;
  pin(i);
});
addEventListener("pointerup", () => { held = false; });
$("reader").addEventListener("input", (event) => { if (phase() !== "running" && S.marks.n > 0) pin(Number(event.target.value)); });
new ResizeObserver(() => { if (!S.place || strip.clientWidth !== S.place.width) { arrange(); refresh("marks"); } }).observe(strip);
document.addEventListener("pointerdown", (event) => { if (!event.target.closest("button,input,select,a,label,summary,pre,[tabindex='0']")) $("page").focus({ preventScroll: true }); });

// ---------- deciding ----------
function write() {
  if (S.sel?.kind !== "finding" || S.choices.has(S.sel.id) || isOver()) return;
  Object.assign(S, { writing: true, tab: "result" });
  refresh("view");
  requestAnimationFrame(() => requestAnimationFrame(() => {
    $("draft")?.focus({ preventScroll: true });
    $("draft")?.setSelectionRange(0, 0);
    $("draft-name")?.scrollIntoView({ block: "start" });
  }));
}
/** Back up to the marks, when a long comment has pushed them out of sight. */
function backUp() {
  if (strip.getBoundingClientRect().top < 0) scrollTo({ top: Math.max(0, scrollY + strip.getBoundingClientRect().top - 24), behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}
function decide(how) {
  if (S.sel?.kind !== "finding" || S.choices.has(S.sel.id) || isOver() || replaying) return;
  const { id } = S.sel;
  S.choices.set(id, how);
  S.order.push(id);
  remember();
  S.writing = false;
  const rest = undecided();
  const next = rest.find((one) => one.id > id) ?? rest[0];
  if (next) {
    choose({ kind: "finding", id: next.id });
    S.message = how === "comment" ? "It’s in the comment, which goes out after your last decision." : how === "intended" ? "Marked as intended." : "Skipped.";
  } else {
    S.sel = { kind: "done" };
    S.message = "";
    countDown();
  }
  refresh("marks");
  backUp();
}

/** Nothing leaves this page before the seconds are over. Typing a reason stops the clock. */
let clock;
function countDown() {
  clearInterval(clock);
  S.send = { state: "waiting", left: SECONDS };
  const mine = S;
  clock = setInterval(() => {
    if (mine !== S || S.send?.state !== "waiting") return clearInterval(clock);
    if (S.send.hold) return;
    if (S.send.left > 1) S.send.left--;
    else {
      clearInterval(clock);
      deliver();
    }
    refresh("view");
  }, 1000);
}
function hold(on) {
  if (S.send?.state !== "waiting") return;
  Object.assign(S.send, { hold: on, left: SECONDS });
  refresh("view");
}
async function deliver() {
  const comment = decisions("comment");
  const edited = comment.some((id) => S.drafts.has(id));
  const answer = { ...(edited ? { text: wholeComment() } : {}), comment, intended: decisions("intended").map((id) => ({ id, reason: (S.reasons.get(id) ?? "").trim() })), post: comment.length > 0 && Boolean(S.start.pull) };
  Object.assign(S, { send: { state: "sending" }, message: "" });
  refresh("view");
  try {
    await ask(`api/reviews/${S.start.id}/decide`, answer);
    if (answer.post) ravens.carry();
  } catch (error) {
    S.send = { state: "error", text: error.message };
    refresh("view");
  }
}
function reopen(id) {
  clearInterval(clock);
  const how = S.choices.get(id);
  S.choices.delete(id);
  S.order = S.order.filter((one) => one !== id);
  remember();
  choose({ kind: "finding", id });
  Object.assign(S, { send: undefined, writing: how === "comment", message: how === "comment" ? "" : "Undone." });
  refresh("marks");
}
function takeBack() {
  if (isOver() || replaying) return;
  const id = S.sel?.kind === "finding" && S.choices.has(S.sel.id) ? S.sel.id : S.order.at(-1) ?? [...S.choices.keys()].at(-1);
  if (id !== undefined) reopen(id);
}

// ---------- the server ----------
async function ask(path, body) {
  const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }).catch(() => { throw new Error("The server doesn’t answer. Start it again with: npm start"); });
  const answer = await response.json();
  if (!response.ok) throw new Error(answer.error);
  return answer;
}
const tell = (error) => { S.message = error.message; refresh("view"); };

async function check(link) {
  if (S.starting || replaying) return;
  if (!link) {
    S.message = "Paste a link to a pull request first.";
    refresh("view");
    return typeLink();
  }
  Object.assign(S, { starting: true, message: "Downloading both versions." });
  refresh("view");
  try {
    show((await ask("api/reviews", { link })).id, true);
  } catch (error) {
    S.starting = false;
    tell(error);
  }
}
async function stop() {
  try {
    await ask(`api/reviews/${S.start.id}/kill`);
    S.message = "";
  } catch (error) { tell(error); }
}
async function resume() {
  try {
    await ask(`api/reviews/${S.start.id}/resume`);
    expect();
  } catch (error) { tell(error); }
}
/** A process that was just started needs a moment before it says so. */
function expect() {
  Object.assign(S, { expecting: Date.now() + 8000, message: "" });
  setTimeout(() => refresh("data"), 8100);
  refresh("data");
}
function again() {
  if (replaying) return replay(replaying);
  const now = phase();
  if (now === "stopped" || now === "failed") resume();
  else if (now === "done" && S.start.pull) check(S.start.pull);
}

let source;
function show(id, isNew = false) {
  source?.close();
  clearInterval(clock);
  S = blank();
  if (isNew) expect();
  history.replaceState(null, "", `?review=${encodeURIComponent(id)}`);
  source = new EventSource(`api/reviews/${encodeURIComponent(id)}/events`);
  source.addEventListener("start", (message) => {
    const start = JSON.parse(message.data);
    // The server sends everything again after a break. What the person did in the meantime stays.
    const { sel, cur, tab, seen, writing, choices, order, reasons, drafts, send, expecting } = S;
    const same = S.start?.id === start.id;
    S = Object.assign(blank(), { start, expecting }, same ? { sel, cur, tab, seen, writing, choices, order, reasons, drafts, send } : {});
    if (!same) {
      try {
        const saved = JSON.parse(localStorage.getItem(shelf()));
        if (saved && !start.decided) Object.assign(S, { choices: new Map(saved.choices), order: saved.choices.map(([one]) => one), reasons: new Map(saved.reasons), drafts: new Map(saved.drafts ?? []) });
      } catch {}
    }
    if (document.activeElement !== $("link")) $("link").value = start.pull ?? "";
    listEarlier();
    refresh("data");
  });
  source.addEventListener("process", (message) => {
    const { pid } = JSON.parse(message.data);
    Object.assign(S, { pid: pid ?? undefined, caughtUp: true, ...(pid ? { expecting: 0 } : {}) });
    refresh("data");
  });
  source.onmessage = (message) => { happen(JSON.parse(message.data)); refresh("data"); };
  source.onerror = () => {
    if (source.readyState === EventSource.CLOSED && !S.start) tell(new Error("There is no such check."));
    else if (S.start) tell(new Error("The server doesn’t answer. Start it again with: npm start"));
  };
  refresh("data");
}

/** Plays a recording in its real order and pace, but cuts long waits short. */
async function replay(name) {
  replaying = name;
  const { start, events } = await (await fetch(`replays/${encodeURIComponent(name)}.json`)).json();
  S = Object.assign(blank(), { start });
  $("link").value = start.pull ?? "";
  const mine = S;
  refresh("data");
  for (const [i, event] of events.entries()) {
    const gap = i === 0 ? 0 : Math.min(1200, event.t - events[i - 1].t);
    if (gap > 15) await new Promise((resolve) => setTimeout(resolve, gap));
    if (event.type === "worker" && event.resumed && i > 0) {
      // The moment the process was killed left no event of its own.
      S.pid = undefined;
      refresh("data");
      await new Promise((resolve) => setTimeout(resolve, 2800));
    }
    if (S !== mine) return;
    if (event.type === "worker") Object.assign(S, { pid: event.pid, caughtUp: true });
    happen(event);
    refresh("data");
  }
}

async function listEarlier() {
  earlier = await fetch("api/reviews").then((response) => response.json()).catch(() => []);
  const when = (id) => {
    const [, day, hours, minutes] = /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)/.exec(id) ?? [];
    return day ? `, ${new Date(`${day}T${hours}:${minutes}:00Z`).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : "";
  };
  const select = $("past");
  select.hidden = earlier.length === 0;
  select.replaceChildren(el("option", { value: "", textContent: "Earlier checks" }), ...earlier.map(({ id, title }) => el("option", { value: id, textContent: `${title}${when(id)}` })));
  select.value = earlier.some(({ id }) => id === S.start?.id) ? S.start.id : "";
  refresh("view");
}

// ---------- the header and the keys ----------
const typeLink = () => { $("link").focus(); $("link").select(); };
function flipTheme() {
  const theme = document.documentElement.className === "dark" ? "light" : "dark";
  document.documentElement.className = theme;
  try { localStorage.setItem("two-ravens-theme", theme); } catch {}
  refresh("view");
}
function flipHelp(show_ = $("help").hidden) {
  $("help").hidden = !show_;
  $("keys").setAttribute("aria-expanded", String(show_));
}
$("help").append(...KEYS.flatMap(([a, b, text]) => [el("div", {}, el("kbd", { textContent: a }), b ? el("kbd", { textContent: b }) : null), el("div", { textContent: text })]));
$("theme").onclick = flipTheme;
$("keys").onclick = () => flipHelp();
$("ask").addEventListener("submit", (event) => { event.preventDefault(); if (phase() === "running") stop(); else check($("link").value.trim()); });
$("past").addEventListener("change", (event) => { if (event.target.value) show(event.target.value); });
let copying;
async function copy(text) {
  S.copied = await navigator.clipboard.writeText(text).then(() => "yes", () => "no");
  clearTimeout(copying);
  copying = setTimeout(() => { S.copied = ""; refresh("view"); }, 1800);
  refresh("view");
}

document.addEventListener("keydown", (event) => {
  const { tagName, type } = event.target;
  const go = (work) => { event.preventDefault(); work(); };
  if (S.writing && event.key === "Enter" && (event.metaKey || event.ctrlKey)) return go(() => decide("comment"));
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const slider = tagName === "INPUT" && type === "range";
  if ((tagName === "INPUT" && !slider) || tagName === "TEXTAREA" || tagName === "SELECT") {
    if (event.key === "Escape") go(() => { event.target.blur(); if (S.writing) { S.writing = false; refresh("view"); } });
    return;
  }
  if (slider && event.key.startsWith("Arrow")) return;
  const key = event.key.toLowerCase();
  if (key === "?") return go(() => flipHelp());
  if (key === "escape") return !$("help").hidden || S.writing ? go(() => { flipHelp(false); S.writing = false; refresh("view"); }) : undefined;
  if (key === "t") return go(flipTheme);
  if (key === "/") return go(typeLink);
  if (key === "r") return go(again);
  if (phase() !== "done") {
    if (key === "arrowright") return go(() => turn(1));
    if (key === "arrowleft") return go(() => turn(-1));
    return;
  }
  // The arrows also scroll what has the focus, such as a long script.
  const scrolls = event.target.closest?.("pre,.diff,.draft");
  if (key === "j" || (key === "arrowdown" && !scrolls)) return go(() => walk(1));
  if (key === "k" || (key === "arrowup" && !scrolls)) return go(() => walk(-1));
  if (key === "arrowright" && !scrolls) return go(() => turn(1));
  if (key === "arrowleft" && !scrolls) return go(() => turn(-1));
  if (/^[1-9]$/.test(key)) return items()[key - 1] ? go(() => open(items()[key - 1])) : undefined;
  if (key === "u") return go(takeBack);
  if (key === "c") return go(write);
  if (key === "i") return go(() => decide("intended"));
  if (key === "s") return go(() => decide("skip"));
});

const wanted = new URLSearchParams(location.search);
if (wanted.get("replay")) replay(wanted.get("replay"));
else {
  if (wanted.get("review")) show(wanted.get("review"));
  else typeLink();
  listEarlier();
}
refresh("data");
