// The report page. It draws what the server says about a check: events that arrive live, or a recording of them.
import { linesOfDiff, piecesOf, withPieces } from "./code.js";
import { commentOf, sectionOf } from "./comment.js";
import { FRAMES } from "./frames.js";
import { createDrop, gel, growFrom, springs } from "./gel.js";
import { bendingFilter, glass } from "./glass.js";
import { createLiquid } from "./liquid.js";
import { blocksOf } from "./markdown.js";
import { EFFECT_OF, PROMISES, SEARCHES, foldName, isDifferent, layout, markAt, marksOf, ownersFrom, ownersOf, pathOf, searchOf, subjectOf } from "./marks.js";
import { COLOURS, createRavens } from "./ravens.js";
import { drawRidges } from "./ridges.js";
import { floatingScroll } from "./scroll.js";
import { callsOf, partsOf, rowsOf } from "./values.js";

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
const drawn = (svg) => document.createRange().createContextualFragment(svg).firstChild;
const icon = (name, more = "") => drawn(`<svg class="icon ${more}" aria-hidden="true"><use href="#${name}"/></svg>`);
const fmt = (n) => n.toLocaleString("en-US");
const count = (n, one, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;
const cut = (text, length) => (text.length <= length ? text : `${text.slice(0, length)}…`);
/** Long names may break after a dot or an underscore instead of anywhere. */
const soft = (text) => text.split(/(?<=[._/])(?=\w)/).flatMap((part, i) => (i > 0 ? [el("wbr"), part] : [part]));
/** The same, with its `code` set as code. */
const rich = (text) => text.split(/`([^`]+)`/).flatMap((part, i) => (i % 2 ? [el("code", {}, soft(part))] : soft(part)));
const oneLine = (text) => text.replace(/\s+/g, " ").trim();
const sentence = (list) => (list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`);
const capital = (text) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
const curly = (text = "") => text.replaceAll("'", "’");
const lessMotion = matchMedia("(prefers-reduced-motion: reduce)");

const STEPS = {
  environment: "made to run", context: "code read", "huginn-values": "odd values", "huginn-removed": "removed lines", "huginn-sizes": "sizes", "huginn-state": "state", "huginn-mixes": "combinations", "huginn-texts": "text",
  "muninn-reads": "text read", "muninn-promises": "promises", flight: "first round", "huginn-scout": "likeliest breaks", "huginn-closer": "closer look", "second-flight": "second round", settle: "confirmed", "muninn-fit": "three votes", evidence: "scripts", "muninn-judge": "judged", report: "report",
};
/** The same steps as a person would tell them. */
const STAGES = [
  { name: "Get both versions to run", steps: ["environment"] },
  { name: "Read the code and the text", steps: ["context", "muninn-reads"] },
  { name: "Write trials", steps: ["huginn-values", "huginn-removed", "huginn-sizes", "huginn-state", "huginn-mixes", "huginn-texts", "muninn-promises"] },
  { name: "Run every input on both versions", steps: ["flight", "huginn-scout", "huginn-closer", "second-flight"] },
  { name: "Run what differs again, to be sure", steps: ["settle", "muninn-fit", "evidence"] },
  { name: "Hold each finding against its evidence", steps: ["muninn-judge", "report"] },
];
const KIND = {
  ".": "Same result in both versions", r: "The same, but rounded differently", m: "The same, but worded differently", b: "Breaks in the new version", h: "Never finishes in the new version", l: "Loses part of the result", v: "Gives a different result",
  a: "Has something more in the result", o: "Comes in a different order", s: "Comes in a different form", e: "Has a different side effect", t: "Raises a different error", w: "Works now, it raised an error before",
};
const DECIDED = { comment: "in the comment", intended: "intended", skip: "skipped" };
const SIGN = { comment: "s-comment", intended: "s-yes", skip: "s-skip" };
const KEYS = [["Comment on the finding", "C"], ["Mark it as intended", "I"], ["Skip it", "S"], ["Undo", "U"], ["Next or previous finding", "J", "K"], ["Along its marks", "←", "→"], ["Open a finding or promise", "1", "9"], ["Carry on, or check again", "R"], ["Light or dark", "T"], ["Type a pull request", "/"], ["This list", "?"]];
const SECONDS = 5; // to undo before anything leaves this page

const strip = $("strip");
const ravens = createRavens({ perch: $("perch"), caption: $("caption") });
/** The surface under the ravens, where the browser can draw it. */
const liquid = createLiquid({ ravens });
if (liquid) ravens.standOn({ depthAt: (x) => liquid.depthAt(x), hit: (x, strength) => liquid.hit(x, strength), wake: liquid.wake });

// ---------- everything about the check on screen ----------
const blank = () => ({
  start: undefined, opening: false, trials: new Map(), back: new Map(), steps: new Map(), workers: [], log: [], claims: undefined, settled: [], report: undefined, decided: undefined, diff: "",
  pid: undefined, caughtUp: false, expecting: 0, failed: undefined, rows: 10, follow: undefined, followAt: 0, huginn: undefined,
  marks: marksOf(new Map()), of: new Map(), place: undefined,
  sel: undefined, cur: -1, hover: -1, near: false, touch: false, peek: 0, only: "", seen: false, tab: "result", example: 0, whole: new Set(), writing: false,
  choices: new Map(), order: [], reasons: new Map(), drafts: new Map(), links: undefined, send: undefined, message: "", copied: "", raw: false, preview: false, began: 0, quick: false,
});
let S = blank();
let earlier = [];
let served = true; // whether there is a server that can check something, or only recordings
let replaying; // the name of the recording on screen
let wanted; // what the address asks to open

function phase() {
  if (!S.start) return S.opening ? "opening" : "home";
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
const isOver = () => Boolean(S.decided) || ["sending", "sent", "tried"].includes(S.send?.state);
const undecided = () => surprises().filter(({ id }) => !S.choices.has(id));
const decisions = (how) => [...S.choices].filter(([, choice]) => choice === how).map(([id]) => id);
const pullNumber = () => /\/pull\/(\d+)/.exec(S.start?.pull ?? "")?.[1];

/** Decisions survive a reload, until they are sent. */
const shelf = () => `two-ravens-${S.start?.id}`;
function remember() {
  if (replaying) return;
  try {
    if (S.choices.size > 0 && !isOver()) localStorage.setItem(shelf(), JSON.stringify({ choices: [...S.choices], reasons: [...S.reasons], drafts: [...S.drafts] }));
    else localStorage.removeItem(shelf());
  } catch {}
}

// ---------- what the check reports ----------
function note(key, left, right = "") {
  const known = S.log.find((line) => line.key === key);
  if (known) Object.assign(known, { left, right });
  else S.log.push({ key, left, right });
}
const noted = (kind) => S.log.filter(({ key }) => key.startsWith(kind));

function happen(event) {
  switch (event.type) {
    case "worker":
      S.workers.push({ pid: event.pid, kept: event.kept.length });
      S.began = event.t;
      S.failed = undefined;
      for (const [step, state] of S.steps) if (state === "started") S.steps.delete(step);
      for (const step of event.kept) S.steps.set(step, "kept");
      break;
    case "say": note(`say ${event.text}`, event.text); break;
    case "context": S.diff = event.diff ?? ""; break;
    case "bird": {
      const search = SEARCHES.findIndex(({ id }) => id === event.bird);
      S.back.set(search, event.trials.length);
      S.huginn = search;
      break;
    }
    case "promises": S.claims = event.claims; break;
    case "trials": for (const { id, name, code } of event.trials) S.trials.set(id, { name, code, marks: "", examples: [] }); break;
    case "inputs": {
      const trial = S.trials.get(event.trial);
      if (!trial) break;
      trial.marks += event.marks;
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
    case "confirmed": note("confirmed", "", `${event.confirmed} of ${count(event.of, "difference")} came back`); break;
    case "settled": S.settled = event.differences; break;
    case "wording": note(`wording ${event.sentence}`, event.sentence); break;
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
let scene; // the start page or a check
/** data: new events. marks: other colours or places. view: other words. */
function refresh(...what) {
  for (const one of what) dirty.add(one);
  frame ||= requestAnimationFrame(update);
}
function update() {
  frame = 0;
  const now = phase();
  if (now === "opening") return; // what's on the page stays until the first events are here
  const turned = scene !== (now === "home" ? "home" : "check");
  const ledge = now === "home" ? $("ask") : tour >= 0 ? TOUR[tour].at() : strip;
  const moves = $("perch").parentElement !== ledge;
  const spots = moves && scene ? ravens.spot() : undefined;
  if (turned) setTheScene(now);
  if (moves) ledge.append($("perch"));
  if (now === "home") liquid?.cover($("ask"), { moon: document.querySelector(".moon") });
  else liquid?.cover(document.querySelector(".band"), { hollow: true, moon: $("moonrise") });
  if (dirty.has("data")) derive(now);
  if (dirty.has("data") || dirty.has("marks")) drawMarks(now);
  if (dirty.has("data") || dirty.has("marks") || dirty.has("view")) {
    drawHeader(now);
    drawLegend(now);
    drawLists(now);
    drawEvidence(now);
    drawDetails(now);
    drawDock(now);
  }
  drawHere(now);
  if (spots) ravens.come(spots);
  else if (turned && now === "home" && !lessMotion.matches) arrive();
  ravens.sleep(now === "failed");
  if (now === "done" && revealed !== S.start.id) reveal();
  if (now === "done") keepAddress();
  dirty.clear();
  if (document.activeElement === document.body && document.hasFocus()) $("page").focus({ preventScroll: true });
}

/** On the start page the ravens come in from both sides and land on the glass. */
function arrive() {
  const { top } = $("ask").getBoundingClientRect();
  ravens.come([[-120, top - 150], [innerWidth + 160, top - 210]]);
}

/** A result opens from left to right, like a page that is read. */
let revealed;
function reveal() {
  revealed = S.start.id;
  // The first result a person ever sees comes with a way around it.
  if (!hasSeenTour() && surprises().length > 0) setTimeout(() => { if (S.report && tour < 0 && S.sel?.kind === "finding" && S.choices.size === 0 && !S.writing) lead(0); }, 1500);
  if (lessMotion.matches || !S.marks.n) return;
  $("marks").animate([{ clipPath: "inset(-30px 100% -30px -10px)" }, { clipPath: "inset(-30px -10px -30px -10px)" }], { duration: 850, easing: "cubic-bezier(.35,0,.2,1)" });
}

/** From the start page to a check: the link field moves up into the bar, and the ravens fly to the marks. */
function setTheScene(now) {
  const first = scene === undefined;
  scene = now === "home" ? "home" : "check";
  const form = $("ask");
  const from = form.getBoundingClientRect();
  $("page").dataset.phase = now;
  $(scene === "home" ? "ledge" : "bar").append(form);
  const to = form.getBoundingClientRect();
  if (!first && from.width > 0 && to.width > 0 && !lessMotion.matches) form.animate([{ transformOrigin: "0 0", transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})` }, { transformOrigin: "0 0", transform: "none" }], { duration: 560, easing: "cubic-bezier(.3,1.25,.4,1)" });
  for (const one of dirty) if (one === "view" || one === "marks") dirty.add("data");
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
    const asked = items().find(({ kind, id }) => wanted?.kind === kind && wanted.id === id);
    wanted = undefined;
    if (asked) choose(asked);
    else if (first && !S.decided) choose({ kind: "finding", id: first.id });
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
  $("page").dataset.phase = now;
  $("check").disabled = Boolean(S.starting);
  const does = served ? "Check" : "Look at a finished check";
  fill($("check"), `${does} ${S.starting}`, () => [S.starting ? icon("s-busy", "spins") : does]);
  $("check").setAttribute("aria-label", S.starting ? "Downloading both versions" : does);
  const dark = document.documentElement.className === "dark";
  fill($("theme"), String(dark), () => [icon(dark ? "i-sun" : "i-moon")]);
  for (const name of ["aria-label", "title"]) $("theme").setAttribute(name, dark ? "Light colours" : "Dark colours");
  document.title = !start ? "Two Ravens" : now === "running" ? `${count(S.marks.n, "input")}, ${start.title}` : now === "done" ? `${start.title}: ${curly(S.report.headline)}` : `${start.title}, Two Ravens`;
  $("page").classList.toggle("unserved", !served);
  drawHint();
  $("past").hidden = now === "home" || earlier.length === 0;
  $("recent").hidden = earlier.length === 0;
  fill($("recent-list"), JSON.stringify(earlier), () => earlier.slice(0, 8).map((one) => pastRow(one, "recent")));
  fill($("earlier-list"), JSON.stringify([earlier, start?.id]), () => earlier.map((one) => pastRow(one, "earlier")));
  if (!start) return;
  fill($("tape"), `${replaying} ${now}`, () => (!replaying ? [] : [
    "Recording of a real check",
    now === "done" ? button("Watch it run", "watch", () => play(replaying, true), { className: "link" }) : button("Skip to the result", "watch", () => { S.quick = true; }, { className: "link" }),
  ]));
  $("title").textContent = cut(titleOf(start), 180);
  const place = start.pull ? `${start.pull.split("/").slice(3, 5).join("/")} #${pullNumber()}` : start.title;
  fill($("where"), `${place} ${start.author}`, () => [start.pull ? el("a", { href: start.pull, textContent: place }) : place, start.author ? ` by ${start.author}` : ""]);
  const verdict = {
    running: "Looking for what it doesn’t mention.", failed: pausedUntil() ? `Paused until ${pausedUntil()}.` : "The check couldn’t finish.",
    stopped: S.marks.n > 0 ? `Stopped early, after ${count(S.marks.n, "input")}.` : "Stopped early, before the first input.", done: curly(S.report?.headline),
  }[now];
  $("verdict").textContent = verdict;
  $("verdict").classList.toggle("long", verdict.length > 72);
}
/** Under the link field: what was pasted, or what to paste. */
function drawHint() {
  const found = linkOf($("link").value);
  const known = found && earlier.find(({ title, headline }) => headline && title.toLowerCase() === found.name.toLowerCase());
  const [key, make] = S.message ? [S.message, () => [S.message]]
    : !served ? ["unserved", () => ["Checks run on your own computer. This copy shows recordings of real ones."]]
    : known ? [`known ${known.id}`, () => [`You checked this one ${whenOf(known.id, true)}. `, button("Open the result", "known", () => go(`?review=${encodeURIComponent(known.id)}`), { className: "link" }), " or check it again."]]
    : found ? [found.name, () => [`Pull request ${found.number} of ${found.project}. A check takes one to four minutes.`]]
    : ["", () => ["For Python projects on GitHub. Nothing is posted without you."]];
  fill($("hint"), key || "default", make);
  $("hint").className = key ? "" : "muted";
}
/** The pull request a link leads to. */
function linkOf(text) {
  const [, owner, repo, number] = /(?:^|\/\/|\s)(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/.exec(text) ?? [];
  return number ? { project: `${owner}/${repo}`, number, name: `${owner}/${repo}#${number}`, link: `https://github.com/${owner}/${repo}/pull/${number}` } : undefined;
}

/** When a check began: the time today, else the day. */
function whenOf(id, spoken = false) {
  const [, day, hours, minutes] = /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)/.exec(id) ?? [];
  if (!day) return "";
  const at = new Date(`${day}T${hours}:${minutes}:00Z`);
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86_400_000);
  const time = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const date = at.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return days === 0 ? (spoken ? `today at ${time}` : time) : days === 1 ? (spoken ? "yesterday" : "Yesterday") : spoken ? `on ${date}` : date;
}
/** Red for a change that nobody mentioned, gold for kept promises, open when the check has no clear answer. */
function signOf({ headline = "", running }) {
  if (running) return icon("s-busy", "spins");
  if (/doesn.t mention|says nothing changes, but/i.test(headline)) return icon("s-open", "red");
  if (/^Does what it says/.test(headline)) return icon("s-yes", "gold");
  return icon(/^Found no change/.test(headline) ? "s-yes" : "s-unclear", "muted");
}
/** An earlier check, on the start page and in the panel. */
function pastRow(one, where) {
  const { id, title, headline, running } = one;
  return button([signOf(one), el("b", {}, soft(title)), el("span", { textContent: whenOf(id) }), el("span", { textContent: running ? "Running now" : curly(headline) || "Stopped early" })], `${where} ${id}`, () => {
    if ($("earlier").matches(":popover-open")) $("earlier").hidePopover();
    go(`?review=${encodeURIComponent(id)}`);
  }, { className: "past", "aria-current": id === S.start?.id ? "true" : undefined });
}

const kindOfMark = (i) => (!isDifferent(S.marks.letters[i]) ? "same" : S.marks.owner[i] > 0 ? "red" : S.marks.owner[i] < 0 ? "kept" : "open");
function drawLegend(now) {
  const { letters, n } = S.marks;
  const sum = { same: 0, nearly: 0, kept: 0, red: 0, open: 0 };
  for (let i = 0; i < n; i++) sum[letters[i] !== "." && !isDifferent(letters[i]) ? "nearly" : kindOfMark(i)]++;
  const all = S.report?.counts.inputs ?? n;
  /** Pointing at a part shows only these marks, and a click leads to the first one. */
  const part = (colour, number, text, only) => {
    const words = [el("i", { className: only === "same" ? "short" : "", style: `--of:var(--${colour})` }), el("b", { textContent: fmt(number) }), ` ${text}`];
    if (now === "running" || number === 0) return el("span", {}, words);
    const node = button(words, `part ${only}`, () => { pin(S.marks.letters.findIndex((_, i) => kindOfMark(i) === only)); lookClosely(); }, { className: "part" });
    const look = (on) => () => { $("marks").dataset.only = on ? only : ""; };
    Object.assign(node, { onpointerenter: look(true), onpointerleave: look(false), onfocus: look(true), onblur: look(false) });
    return node;
  };
  const done = Boolean(S.report);
  const trials = [...S.back.values()].reduce((one, more) => one + more, 0);
  fill($("legend"), JSON.stringify([now, all, sum, n === 0 && trials]), () => (n === 0 ? [el("span", { textContent: all > 0 ? `${count(all, "input")}, each run on both versions` : trials > 0 ? `${count(trials, "trial")} written, none has run yet` : now === "running" ? "Every input will be a mark here." : "No input was tried." })] : [
    el("span", { textContent: `${count(all, "input")}${done ? "" : " so far"}, each run on both versions` }),
    part("mark", sum.same + sum.nearly, sum.nearly > 0 ? `the same, ${fmt(sum.nearly)} of them nearly` : "the same", "same"),
    sum.kept > 0 ? part("gold", sum.kept, "as promised", "kept") : null,
    sum.red > 0 ? part("red", sum.red, "not mentioned", "red") : null,
    sum.open > 0 || !done ? part("mark", sum.open, done ? "different, but not sorted" : "different", "open") : null,
  ]));
}

/** The kinds of marks from the bottom to the top: its name, whether it's tall, and which marks it holds. */
function layers() {
  const { letters, owner } = S.marks;
  const lit = S.peek || ownerOf(S.sel);
  const open = (i) => owner[i] > 0 && !S.choices.has(owner[i]) && !S.decided;
  return [
    ["same", false, (i) => !isDifferent(letters[i])],
    ["unsorted", true, (i) => owner[i] === 0 && isDifferent(letters[i])],
    ["gold", true, (i) => owner[i] < 0],
    ["decided-marks", true, (i) => owner[i] > 0 && !open(i)],
    ["others", true, (i) => open(i) && lit > 0 && owner[i] !== lit],
    ["lit", true, (i) => open(i) && (lit <= 0 || owner[i] === lit)],
  ];
}
function drawMarks(now) {
  const { place, marks } = S;
  const height = Math.max(place.height, 1);
  strip.classList.toggle("dense", place.cell !== 4);
  strip.classList.toggle("calm", marks.n === 0);
  strip.classList.toggle("fills", !S.report && place.wide);
  strip.style.paddingBottom = place.wide ? `${4 + place.lines * 18}px` : "0";
  $("marks").setAttribute("height", height);
  $("reader").style.height = `${height}px`;
  document.querySelector(".ring").style.height = `${height + 16}px`;
  $("reader").max = Math.max(0, marks.n - 1);
  $("reader").disabled = marks.n === 0;
  for (const [id, tall, wanted] of layers()) {
    const d = pathOf(marks, place, tall, wanted);
    if ($(id).getAttribute("d") !== d) $(id).setAttribute("d", d);
  }
  const live = !S.report;
  fill($("labels"), JSON.stringify([place.width, place.height, place.lines, place.wide, place.at.map(({ group, x, y }) => [group.at, group.n, x, y, S.back.get(group.at), S.steps.get(group.id)]), live, now]), () => place.at.map(({ group, x, y, width }) => {
    const number = group.n > 0 ? fmt(group.n) : S.back.has(group.at) ? count(S.back.get(group.at), "trial") : now === "running" && S.steps.get(group.id) === "started" ? "being written" : "";
    const label = el("div", {}, place.lines === 3 ? foldName(group.name).flatMap((part, i) => (i > 0 ? [el("br"), part] : [part])) : group.name, place.lines > 1 ? el("br") : " ", el("span", { textContent: number }));
    Object.assign(label.style, { left: `${x}px`, top: `${place.wide ? place.height + 8 : y - 22}px`, width: live && place.wide ? `${width}px` : "" });
    return label;
  }));
}

// ---------- the lens ----------
const LENS = { width: 148, height: 76, radius: 38 };
const lens = el("div", { className: "lens" }, drawn(`<svg viewBox="0 0 ${LENS.width} ${LENS.height}" aria-hidden="true"><g style="filter:url(#lens-bend)"><rect class="floor" width="${LENS.width}" height="${LENS.height}"/><g>${layers().map(([name]) => `<path class="${name}"/>`).join("")}<rect class="here" rx="1.6"/></g></g></svg>`));
strip.append(lens);
bendingFilter("lens-bend", { ...LENS, edge: 17, thick: 11, gap: 3 });
/** The lens is a drop as well: it follows a little late, and stretches on the way. */
const lensBody = springs({ x: 0, y: 0 }, ({ x, y }, speed) => {
  const long = Math.min(0.24, Math.abs(speed.x) / 5200);
  const high = Math.min(0.14, Math.abs(speed.y) / 5200);
  lens.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${(1 + long - high * 0.5).toFixed(4)}, ${(1 - long * 0.55 + high).toFixed(4)})`;
}, { stiff: 620, damp: 34 });

/** The marks around one of them, larger. */
function drawLens(at) {
  const wasOn = lens.classList.contains("on");
  lens.classList.toggle("on", at >= 0);
  if (at < 0) return;
  const { place, marks } = S;
  const large = place.cell === 4;
  const zoom = large ? 2.5 : 3.4;
  const [x, y] = [place.X[at] + (large ? 2.5 : 1), place.Y[at]];
  const [wide, high] = [LENS.width / 2 / zoom, LENS.height / 2 / zoom];
  const group = lens.querySelector("g g");
  layers().forEach(([, tall, wanted], i) => group.children[i].setAttribute("d", pathOf(marks, place, tall, wanted, { left: x - wide, right: x + wide, top: y - high, bottom: y + high })));
  for (const [name, value] of Object.entries({ x: x - (large ? 3 : 2), y: y - place.row / 2 - 0.6, width: large ? 6 : 4, height: place.row + 1.2 })) group.lastChild.setAttribute(name, value);
  group.setAttribute("transform", `translate(${LENS.width / 2} ${LENS.height / 2}) scale(${zoom}) translate(${-x} ${-y})`);
  // A finger would cover it.
  const over = { x: Math.round(x), y: Math.round(S.touch ? y - 66 : y) };
  if (wasOn) lensBody.to(over);
  else lensBody.jump(over);
}

/** What a mark is, in two lines. What went in is only known for the examples, so it says "for example". */
function wordsFor(i) {
  const letter = S.marks.letters[i];
  const trial = S.trials.get(S.marks.trialOf[i]);
  const example = isDifferent(letter) ? trial.examples.find(({ effect }) => effect === EFFECT_OF[letter]) : undefined;
  return [oneLine(subjectOf(trial.name)), `${KIND[letter]}${example ? `, for example ${oneLine(cut(example.x, 70))}` : ""}`];
}

/** What Huginn is trying right now. */
function wordsInFlight() {
  const trial = S.trials.get(S.follow);
  if (!trial?.marks) return ["", ""];
  const different = [...trial.marks].filter(isDifferent).length;
  return [oneLine(subjectOf(trial.name)), different > 0 ? `${fmt(different)} of ${count(trial.marks.length, "input")} different` : `${count(trial.marks.length, "input")}, all the same`];
}

/** The mark that is being looked at, the words about it, and the ravens over it. */
function drawHere(now) {
  const { place, marks } = S;
  if (now === "home") return fly(now, -1);
  if (!place) return;
  const at = S.hover >= 0 ? S.hover : S.cur;
  const none = now === "running" || at < 0 || at >= marks.n;
  const close = !none && (S.hover >= 0 || S.near);
  drawLens(close ? at : -1);
  const large = place.cell === 4;
  const [x, y] = none ? [0, 0] : [place.X[at] + (large ? 2.5 : 1), place.Y[at]];
  const end = close ? y - (S.touch ? 104 : 38) : y - place.row / 2 - 3;
  const edge = $("perch").offsetTop || -26;
  $("gaze").setAttribute("d", none || !place.wide || end < edge + 2 ? "" : `M${x} ${edge}V${end}`);
  const ring = none || close || S.sel?.kind === "done" ? { width: 0, height: 0 } : { x: x - (large ? 4.5 : 3.5), y: y - place.row / 2 - 2, width: large ? 9 : 7, height: place.row + 4 };
  for (const [name, value] of Object.entries(ring)) $("here").setAttribute(name, value);
  $("here").style.display = ring.width ? "" : "none";
  const words = tour >= 0 ? TOUR[tour].say : now === "running" ? wordsInFlight() : marks.n === 0 || at >= marks.n ? ["", ""] : (S.hover < 0 && !S.seen) || at < 0 ? ["Each mark is one input, run on both versions", "Point at one, or drag across, to see what was tried."] : wordsFor(at);
  $("caption").classList.toggle("empty", !words[0]);
  $("caption").classList.toggle("guide", tour >= 0);
  words.forEach((text, i) => { $("caption").firstChild.children[i].textContent = text; });
  if (tour < 0) words.forEach((text, i) => { $("below").children[i].textContent = text; });
  fill($("ways"), String(tour), () => (tour < 0 ? [] : [
    button(tour < TOUR.length - 1 ? "Next" : "Got it", "tour next", () => lead(tour + 1), { className: "btn pri" }),
    tour < TOUR.length - 1 ? button("Skip", "tour skip", () => lead(-1), { className: "btn" }) : null,
  ]));
  if (!none) {
    $("reader").value = at;
    $("reader").setAttribute("aria-valuetext", wordsFor(at).join(". "));
  }
  fly(now, at);
}

function fly(now, at) {
  if (now === "home") {
    const width = $("ask").clientWidth;
    ravens.free = true;
    return ravens.aim(Math.min(112, width * 0.24), width - Math.min(150, width * 0.24), width);
  }
  if (tour > 0) {
    const width = TOUR[tour].at().clientWidth;
    ravens.free = true;
    return ravens.aim(76, width - 70, width);
  }
  const { place, marks } = S;
  const inPromises = (i) => i >= marks.groups[PROMISES].from && marks.groups[PROMISES].n > 0;
  const home = place.at.find(({ group }) => group.at === PROMISES);
  let muninn = home && place.wide ? home.x + place.cell : place.width - 44;
  // The moon stands behind Muninn's own place, also when he makes room for Huginn.
  $("moonrise").style.left = `${strip.offsetLeft + muninn}px`;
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
  ravens.free = S.hover < 0 && now !== "running";
  ravens.aim(perch, muninn, place.width);
}

// ---------- the two lists ----------
function statusOf(id) {
  if (S.decided) return S.decided.body?.includes(`### ${surprises().find((one) => one.id === id).title.replace(/[\r\n]+/g, " ").replace(/([\\*_[\]<>|])/g, "\\$1")}`) ? (S.decided.link ? "comment posted" : "in the comment") : DECIDED[S.choices.get(id)] ?? "decided";
  return DECIDED[S.choices.get(id)] ?? "to decide";
}
const isSelected = ({ kind, id }) => S.sel?.kind === kind && S.sel.id === id;
/** All marks that belong to it. Without a record of them, the inputs of the example's own trial. */
const inputsOf = (owner, evidence) => S.of.get(owner)?.length ?? evidence.count;
function promiseStatus({ id, kind, verdict, evidence }) {
  if (kind === "keeps") return { kept: ["s-yes", "gold", "Holds in everything that was tried"], broken: ["s-no", "", "Not true"] }[verdict] ?? ["s-unclear", "muted", "Unclear"];
  return { kept: ["s-yes", "gold", evidence ? `Shown by ${count(inputsOf(-id, evidence), "input")}` : "Shown"], broken: ["s-no", "", "Not true"] }[verdict] ?? ["s-unclear", "muted", "No input shows it"];
}

function drawLists(now) {
  const row = (item, sign, title, under) => {
    const node = button([sign, el("b", {}, rich(title)), el("span", { textContent: under })], `row ${item.kind} ${item.id}`, () => { open(item); showEvidence(); }, { className: `row${isSelected(item) ? " on" : ""}`, "aria-pressed": String(isSelected(item)) });
    node.onpointerenter = () => peek(ownerOf(item));
    node.onpointerleave = () => peek(0);
    return node;
  };
  const found = surprises().map(({ id, title, evidence }) => {
    const over = S.choices.has(id) || S.decided;
    return [{ kind: "finding", id }, over ? SIGN[S.choices.get(id)] ?? "s-yes" : "s-open", over ? "muted" : "red", title, `${count(inputsOf(id, evidence), "input")}, ${statusOf(id)}`];
  });
  const empty = { done: "Nothing, in what was tried.", running: "Huginn looks for changes that the text leaves out." }[now] ?? "Nothing sorted before it stopped.";
  fill($("findings"), JSON.stringify([found, S.sel, empty]), () => (found.length > 0 ? found.map(([item, sign, tone, title, under]) => row(item, icon(sign, tone), title, under)) : [el("p", { className: "empty", textContent: empty })]));

  const promises = tested().map((claim) => [{ kind: "promise", id: claim.id }, promiseStatus(claim), `“${claim.quote}”`]);
  const claims = S.report ? [] : (S.claims ?? []).filter(({ kind }) => kind !== "untestable");
  const rest = (S.report?.promises ?? S.claims ?? []).filter(({ kind }) => kind === "untestable");
  const waiting = { done: "It promises nothing about behaviour.", running: "Muninn reads what the text promises." }[now] ?? "Not finished.";
  fill($("promises"), JSON.stringify([promises, claims, rest.length, S.sel, waiting, now]), () => [
    ...promises.map(([item, [sign, tone, under], title]) => row(item, icon(sign, tone), title, under)),
    ...claims.map(({ quote }) => el("div", { className: "row", style: "pointer-events:none" }, icon("s-wait", "muted"), el("b", {}, rich(`“${quote}”`)), el("span", { textContent: now === "running" ? "Being tested" : "Not finished" }))),
    promises.length + claims.length === 0 ? el("p", { className: "empty", textContent: rest.length > 0 ? "It promises nothing that running it could show." : waiting }) : null,
    rest.length > 0 ? el("p", { className: "empty" }, rich(`Can’t be shown by running it: ${sentence(rest.map(({ quote }) => `“${cut(quote, 90)}”`))}`)) : null,
  ]);
}

// ---------- the evidence ----------
function drawEvidence(now) {
  const { sel } = S;
  const [key, make] = now === "running" ? [JSON.stringify([now, stages()]), paneRunning]
    : now !== "done" ? [JSON.stringify([now, S.failed, stages()]), () => paneStopped(now)]
    : sel?.kind === "done" ? [JSON.stringify(["done", [...S.choices], S.decided, S.send?.state === "error", S.send?.text, S.send?.state === "tried", S.copied, S.raw]), paneDone]
    : sel?.kind === "nothing" ? ["nothing", paneNothing]
    : [JSON.stringify([sel, S.tab, S.example, S.writing, S.preview, S.copied, [...S.whole], sel?.kind === "mark" ? S.cur : 0, S.writing ? [...S.choices] : 0]), sel?.kind === "mark" ? paneMark : paneItem];
  drawTabs(now === "done" && ["finding", "promise", "mark"].includes(sel?.kind) ? tabsOf(sel) : []);
  fill($("evidence"), `${S.start?.id} ${key}`, make);
  const shown = JSON.stringify([S.start?.id, now, sel, S.tab]);
  if (shown !== $("evidence").shown && $("evidence").shown && !lessMotion.matches) $("evidence").animate([{ opacity: 0, transform: "translateY(7px)" }, { opacity: 1, transform: "none" }], { duration: 240, easing: "cubic-bezier(.2,.8,.3,1)" });
  $("evidence").shown = shown;
}
function tabsOf(sel) {
  if (sel.kind === "mark") return [["result", "Result"], ["script", "Script"]];
  const { evidence } = sel.kind === "finding" ? surprises().find(({ id }) => id === sel.id) : tested().find(({ id }) => id === sel.id);
  return [["result", "Result"], evidence ? ["script", "Script"] : undefined, S.diff ? ["change", "Code change"] : undefined].filter(Boolean);
}
const drop = createDrop();
/** The buttons stay the same ones, so that the drop behind them can slide from one to the next. */
function drawTabs(names) {
  if (!names.some(([id]) => id === S.tab)) S.tab = "result";
  fill($("tabs"), names.length < 2 ? "" : JSON.stringify(names), () => (names.length < 2 ? [] : [el("div", { className: "tabs", role: "group", "aria-label": "What to show" }, names.map(([id, name]) => button(name, `tab ${id}`, () => { Object.assign(S, { tab: id, writing: false, copied: "" }); refresh("view"); }, { className: "tab" })))]));
  const at = names.findIndex(([id]) => id === S.tab);
  if ($("tabs").firstChild) drop.on($("tabs").firstChild, at);
  $("tabs").querySelectorAll(".tab").forEach((tab, i) => { tab.classList.toggle("on", i === at); tab.setAttribute("aria-pressed", String(i === at)); });
}

const heading = (text) => el("h3", {}, rich(text));
const why = (text) => el("p", { className: "why" }, rich(text));
const small = (text) => el("p", { className: "note" }, el("span", {}, rich(text)));

const isKept = (step) => S.steps.get(step) === "kept";
const isFinished = (step) => ["saved", "kept"].includes(S.steps.get(step));
const finished = () => Object.keys(STEPS).filter(isFinished);
/** Checks from before these steps existed don't have them. */
const isMissing = (step) => !S.steps.has(step) && ((step === "environment" && S.steps.has("context")) || (step === "muninn-reads" && S.steps.has("muninn-promises")));
/** How far it is, from the steps that the check itself says it has begun and saved. */
function stages() {
  const isOver = STAGES.map(({ steps }) => steps.every((step) => isFinished(step) || isMissing(step)));
  const hasBegun = STAGES.map(({ steps }) => steps.some((step) => S.steps.get(step) === "started"));
  const trials = [...S.trials.values()];
  const ran = trials.filter(({ marks }) => marks).length;
  const written = [...S.back.values()].reduce((one, more) => one + more, 0);
  const replaced = noted("wording ").length;
  return STAGES.map(({ name, steps }, i) => {
    const state = isOver[i] ? "done" : hasBegun[i] || (!hasBegun.includes(true) && i === isOver.indexOf(false)) ? "busy" : "";
    const detail = [
      state === "busy" ? noted("say ").at(-1)?.left ?? "" : "",
      S.claims ? count(S.claims.length, "claim") : "",
      written > 0 ? count(written, "trial") : "",
      state === "done" ? count(S.marks.n, "input") : ran > 0 ? `Trial ${fmt(ran)} of ${fmt(trials.length)}` : "",
      noted("confirmed")[0]?.right ?? "",
      replaced > 0 ? `${count(replaced, "title")} said too much` : "",
    ][i];
    return { name, state, detail: state ? detail : "", kept: state === "done" && steps.some(isKept) && steps.every((step) => isKept(step) || isMissing(step)) };
  });
}
function stageRow({ name, state, detail, kept }, stopped = false) {
  const cutOff = stopped && state === "busy";
  const place = stopped && state === "done" ? "on disk" : kept ? "from disk" : "";
  return el("div", { className: `stage ${cutOff ? "cut-off" : state}` }, icon(state === "done" ? "s-yes" : cutOff ? "s-unclear" : state ? "s-busy" : "s-wait"), el("b", { textContent: name }), el("span", { textContent: cutOff ? "Stopped here" : [detail, place].filter(Boolean).join(", ") }));
}

const paneRunning = () => [heading("What the ravens are doing"), el("div", { className: "lines" }, stages().map((stage) => stageRow(stage)))];
function paneStopped(now) {
  const back = pausedUntil();
  return [
    heading(back ? "Today’s free model requests are used up" : now === "failed" ? "What went wrong" : "Nothing is lost"),
    why(back ? `New ones come at ${back} your time. Every finished step is on disk, so it carries on right there.` : now === "failed" ? S.failed : "The process was ended the hard way, without a warning. Every finished step was already on disk, so it carries on right there and does nothing twice."),
    el("div", { className: "lines" }, stages().map((stage) => stageRow(stage, true))),
  ];
}
/** When the first model has free requests again. The check says so itself. Older ones only named midnight in California. */
function pausedUntil() {
  const said = /Go on after (\d{4}-\d\d-\d\dT[\d:.]+Z)/.exec(S.failed ?? "")?.[1];
  if (!said && !/midnight Pacific/.test(S.failed ?? "")) return undefined;
  const back = said ? new Date(said) : new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000);
  while (!said && back.toLocaleString("en-GB", { timeZone: "America/Los_Angeles", hour: "2-digit" }) !== "00") back.setTime(back.getTime() + 3_600_000);
  return back.toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

function paneNothing() {
  const { counts, unreached, skipped } = S.report;
  const changed = counts.changed ?? [...S.marks.letters].filter(isDifferent).length;
  return [
    heading("Nothing found in what was tried"),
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
  const side = (name, sha, rows, others, ink) => el("div", { className: `side${even ? " even" : ""}`, style: even ? `grid-row:span ${rows.length + 1}` : "" },
    el("h4", {}, name, " ", el("span", { textContent: sha.slice(0, 7) })),
    rows.flatMap(({ label, text, changed }, i) => {
      const key = `${name} ${i}`;
      const { before: start, middle, after: end, cut: long } = partsOf(text, changed && even && others[i].label === label ? others[i].text : undefined, S.whole.has(key));
      return [
        el("div", { className: "label", title: label }, soft(cut(oneLine(label), 40))),
        el("div", { className: `value ${changed ? ink : "muted"}` }, start, middle ? el("mark", { textContent: middle }) : null, end, long ? el("div", {}, button(S.whole.has(key) ? "Show less" : `Show all ${fmt(text.length)} characters`, key, () => { S.whole[S.whole.has(key) ? "delete" : "add"](key); refresh("view"); }, { className: "link" })) : null),
      ];
    }));
  return el("div", { className: "sides" }, side("Before", baseSha, old, now, ""), side("After", headSha, now, old, tone));
}
/** Code in the colours of its pieces. */
const ink = (pieces) => pieces.map(({ kind, text }) => (kind ? el("span", { className: `c-${kind}`, textContent: text }) : text));
const inked = (code) => ink(piecesOf(code));
const calls = (lines, name) => el("div", { className: "call well" }, el("span", { textContent: name }), el("code", {}, lines.map((line) => el("div", {}, inked(line)))));
const copyButton = (label, text) => button(S.copied === "yes" ? [icon("i-check"), "Copied"] : S.copied === "no" ? "Copying is blocked here" : label, "copy", () => copy(text()), { className: "btn" });
const scriptTab = (words, script) => [el("div", { className: "between" }, el("span", { className: "muted", textContent: words }), copyButton("Copy script", () => script)), el("pre", { tabIndex: 0 }, inked(script.trim()))];

function diffTab() {
  const row = ({ kind, old, now, text, pieces }) => (kind === "file" ? el("div", { className: "file", textContent: text })
    : kind === "part" ? el("div", { className: "part-of" }, /^\s*(async def|def|class)\b/.test(text) ? `in ${text.trim()}` : "")
    : el("div", { className: `code-line ${kind}` }, el("i", { textContent: old ?? "" }), el("i", { textContent: now ?? "" }), el("i", { textContent: { put: "+", cut: "−" }[kind] ?? "", "aria-label": { put: "added", cut: "removed" }[kind] }), el("code", {}, text ? ink(pieces) : " ")));
  return [
    small("Everything the pull request changes in the code. The check doesn’t record which of these lines is behind a finding."),
    el("div", { className: "diff", tabIndex: 0 }, el("div", {}, withPieces(linesOfDiff(S.diff)).map(row))),
  ];
}

function paneItem() {
  const finding = S.sel.kind === "finding" ? surprises().find(({ id }) => id === S.sel.id) : undefined;
  const claim = finding ? undefined : tested().find(({ id }) => id === S.sel.id);
  const { evidence } = finding ?? claim;
  const top = finding ? [heading(finding.title), finding.decision ? why(`You decided earlier: ${finding.decision}`) : null, finding.why ? why(finding.why) : null] : [heading(`“${claim.quote}”`), why(promiseWords(claim))];
  if (S.tab === "change") return [...top, ...diffTab()];
  if (S.tab === "script") return [...top, ...scriptTab(evidence.checked ? "Ran on both versions. This is all of it." : "The trial. It ran on both versions with many inputs.", evidence.script)];
  const twin = claim?.kind === "keeps" && evidence;
  const marked = marksOfSelection().length;
  return [
    ...top,
    evidence ? el("div", { className: "between" }, calls(evidence.checked ? callsOf(evidence.script) : [evidence.x], evidence.checked ? "Code" : "Input, as it prints")) : null,
    evidence ? sides(evidence.old, evidence.new, evidence.script, finding || twin ? "red" : "gold") : null,
    evidence ? small(proofWords(finding, evidence)) : null,
    evidence?.also.length > 0 ? small(`Also for ${sentence(evidence.also.slice(0, 3).map((x) => `\`${oneLine(cut(x, 90)).replaceAll("`", "’")}\``))}.`) : null,
    evidence && !twin && marked === 0 ? small("Which marks belong to it isn’t recorded, so none light up.") : null,
    ...(S.writing ? draft() : []),
  ];
}
function promiseWords({ kind, verdict, says, why: reason }) {
  if (kind === "keeps") return verdict === "kept" ? "It promises that nothing changes. No input showed otherwise." : reason || "It promises that nothing changes.";
  return `${/[.!?]$/.test(says) ? says : `${says}.`} ${verdict === "kept" ? "These results show it." : reason || "No input showed this difference."}`;
}
function proofWords(finding, { checked, seeded }) {
  const ran = `${checked ? "The same script ran on both versions." : "The trial ran on both versions with this input."}${seeded ? " The new version does this only in some runs, because it depends on Python’s hash seed. The old one gave the same answer every time." : ""}`;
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
  if (S.tab === "script") return [...top, ...scriptTab(`The trial it belongs to: ${oneLine(subjectOf(trial.name))}.`, trial.code)];
  const step = (by, label, sign) => button(icon(sign), label, () => { S.example = (S.example + by + examples.length) % examples.length; refresh("view"); }, { className: "btn small", "aria-label": label });
  return [
    ...top,
    example ? el("div", { className: "between" }, calls([`x = ${example.x}`], "Input"), examples.length > 1 ? el("div", { className: "pager" }, step(-1, "Previous example", "i-left"), el("span", { textContent: `${(S.example % examples.length) + 1} of ${examples.length}` }), step(1, "Next example", "i-right")) : null) : null,
    example ? sides(example.old, example.new, trial.code, "") : null,
    small(example ? `An example from the same trial, ${oneLine(subjectOf(trial.name))}. ${count(example.count, "input")} came out like it.` : `Its trial: ${oneLine(subjectOf(trial.name))}. ${different ? "No example of this kind was saved." : "What went in and what came out is only saved for inputs that differ."}`),
  ];
}

/** Markdown as a person sees it on GitHub. */
function rendered(text) {
  const spans = (parts) => parts.map(({ text: words, code, bold, em, link }) => {
    const node = code ? el("code", { textContent: words }) : link ? el("a", { href: link, textContent: words }) : em ? el("em", { textContent: words }) : words;
    return bold ? el("strong", {}, node) : node;
  });
  return el("div", { className: "paper", tabIndex: 0 }, blocksOf(text).map((block) => {
    if (block.type === "code") return el("pre", {}, block.language === "python" ? inked(block.text) : block.text);
    if (block.type === "list") return el("ul", {}, block.items.map(({ deep, parts }) => el("li", { style: deep ? `margin-left:${deep * 20}px` : "" }, spans(parts))));
    return el({ heading: `h${Math.min(6, (block.level ?? 1) + 3)}`, small: "small" }[block.type] ?? "p", {}, spans(block.parts));
  }));
}
const wholeComment = () => commentOf(S.report, decisions("comment"), S.drafts);
function draft() {
  const { id } = S.sel;
  const number = pullNumber();
  const own = sectionOf(surprises().find((one) => one.id === id));
  const text = el("textarea", { className: "draft", id: "draft", rows: 14, spellcheck: false, maxLength: 12_000, value: S.drafts.get(id) ?? own, oninput: ({ target }) => { S.drafts[target.value.trim() && target.value !== own ? "set" : "delete"](id, target.value); } });
  return [
    el("div", { className: "between draft-head" }, el("label", { id: "draft-name", for: "draft", textContent: number ? `Your comment on pull request ${number}` : "Your comment" }), button(S.preview ? "Go on writing" : "Preview", "preview", () => { S.preview = !S.preview; refresh("view"); if (!S.preview) requestAnimationFrame(() => requestAnimationFrame(() => $("draft")?.focus())); }, { className: "link" })),
    S.preview ? rendered(S.drafts.get(id) ?? own) : text,
    small(replaying ? "In a real check it posts from your GitHub account after your last decision, together with the verdict and the promises. This is a recording, so nothing is sent." : number ? `It posts from your GitHub account after your last decision, together with the verdict and the promises. You get ${SECONDS} seconds to undo.` : `There is no pull request to post it on, so it’s saved on this computer after your last decision. You get ${SECONDS} seconds to undo.`),
  ];
}

function paneDone() {
  const list = surprises();
  const { decided, send } = S;
  const line = ({ id, title }) => {
    const choice = S.choices.get(id);
    const asks = choice === "intended" && !isOver();
    const input = asks ? el("input", { value: S.reasons.get(id) ?? "", placeholder: "Why? It’s remembered for the next check of this project.", "aria-label": `Why is it intended: ${title}`, oninput: (event) => { S.reasons.set(id, event.target.value); remember(); }, onfocus: () => hold(true), onblur: () => hold(false), maxLength: 500 }) : null;
    if (input) input.dataset.k = `reason ${id}`;
    return el("div", { className: "line" }, icon(SIGN[choice] ?? "s-yes"), el("b", {}, rich(title)), el("span", { textContent: capital(statusOf(id)) }), input);
  };
  const failed = send?.state === "error" && !decided;
  const paste = decided?.body && !decided.link ? decided.body : !decided && decisions("comment").length > 0 ? wholeComment() : undefined;
  return [
    heading(failed ? "It couldn’t be sent" : "That’s everything the ravens brought back"),
    failed ? why(send.text) : null,
    decided?.link ? el("p", { className: "why" }, "The comment is posted: ", el("a", { href: decided.link, textContent: decided.link })) : null,
    decided?.remembered > 0 ? why(`${count(decided.remembered, "decision")} remembered for this project.`) : null,
    el("div", { className: "lines" }, list.map(line)),
    paste ? el("div", { className: "between draft-head" }, el("span", { textContent: decided ? "The comment, saved and not posted" : failed ? "The comment, to paste it yourself" : "The whole comment" }), button(S.raw ? "Show it as on GitHub" : "Show the Markdown", "raw", () => { S.raw = !S.raw; refresh("view"); }, { className: "link" })) : null,
    paste ? (S.raw ? el("div", { className: "draft", tabIndex: 0, textContent: paste.trim() }) : rendered(paste)) : null,
    el("div", { className: "after" }, paste ? copyButton("Copy comment", () => paste.trim()) : copyButton("Copy summary", () => `${S.start.title}\n${S.report.headline}\n${list.map(({ id, title }) => `- ${title}: ${statusOf(id)}`).join("\n")}`)),
  ];
}

// ---------- below everything ----------
function drawDetails(now) {
  const { report } = S;
  $("details").hidden = !S.start;
  const done = finished();
  const quiet = SEARCHES.filter((_, at) => S.marks.groups[at].n === 0).map(({ name }) => name);
  const again = S.workers.slice(1);
  const part = (title, text) => (text ? el("div", {}, el("b", { textContent: title }), text) : null);
  const whole = (text) => `${capital(text)}.`;
  const titles = noted("wording ").map(({ left }) => `“${left}”`);
  fill($("details").lastElementChild, JSON.stringify([now, done, quiet, again, titles, Boolean(report)]), () => [
    part("Steps on disk", done.length > 0 ? whole(sentence(done.map((step) => STEPS[step]))) : "None yet."),
    part("Stopped and carried on", again.length > 0 ? again.map(({ pid, kept }, i) => `Process ${S.workers[i].pid} was gone, and process ${pid} went on with ${count(kept, "finished step")} from disk.`).join(" ") : ""),
    part("Titles that said too much", titles.length > 0 ? `The evidence didn’t support ${sentence(titles)}, so code wrote another title.` : ""),
    part("Searches with nothing to try", report && quiet.length > 0 ? whole(sentence(quiet)) : ""),
    part("Small or unusual differences", report?.minor.length > 0 ? report.minor.map(({ title }) => title).join(". ").concat(".") : ""),
    part("Changed lines that no input ran", report?.unreached.length > 0 ? `${report.unreached.join(", ")}.` : ""),
    part("What this can’t tell you", report ? `It covers what was tried, so it can’t prove that nothing else changed.${report.skipped > 0 ? ` ${count(report.skipped, "more kind")} of difference ${report.skipped === 1 ? "was" : "were"} seen but not looked at closely.` : ""}${report.note ? ` ${report.note}` : ""}` : ""),
  ]);
}

/** "42 s", or "1 min 12 s". */
const spanOf = (ms) => { const all = Math.max(0, Math.round(ms / 1000)); return all < 60 ? `${all} s` : `${Math.floor(all / 60)} min ${all % 60} s`; };
function drawDock(now) {
  if (now === "home") return;
  const action = (name, key, go, first) => button(key ? [name, el("kbd", { textContent: key })] : name, `do ${name}`, go, { className: `btn${first ? " pri" : ""}` });
  const saved = `${count(finished().length, "finished step")} ${finished().length === 1 ? "is" : "are"} safe on disk.`;
  const last = S.workers.at(-1)?.pid;
  const { send } = S;
  const waiting = now === "done" && !S.writing && send?.state === "waiting";
  let words = S.message;
  let more = "";
  let undo = false;
  let actions = [];
  if (replaying && now !== "done") {
    words = S.marks.n > 0 ? `${count(S.marks.n, "input")} so far.` : "The ravens are out.";
    more = " Long waits are cut short.";
    actions = [action("Skip to the result", "", () => { S.quick = true; })];
  } else if (now === "running") {
    words ||= S.marks.n > 0 ? `${count(S.marks.n, "input")} so far.` : "The ravens are out.";
    more = S.pid ? ` Working for ${spanOf(Date.now() - S.began)}, process ${S.pid}.` : "";
    actions = [action("Stop", "", stop)];
  } else if (now === "stopped") {
    words ||= `${last ? `Process ${last}` : "The process"} is gone. ${saved}`;
    actions = [action("Carry on", "R", resume, true)];
  } else if (now === "failed") {
    words ||= saved;
    actions = [action(pausedUntil() ? "Carry on" : "Try again", "R", resume, true)];
  } else {
    const mine = S.sel?.kind === "finding" ? S.choices.get(S.sel.id) : undefined;
    const rest = undecided();
    if (S.writing) {
      words = "Edit it as you like. Nothing is posted yet.";
      actions = [action("Cancel", "", () => { S.writing = false; refresh("view"); }), action(pullNumber() ? "Post comment" : "Save comment", /Mac|iP/.test(navigator.platform) ? "⌘ Enter" : "Ctrl Enter", () => decide("comment"), true)];
    } else if (waiting) {
      words = decisions("comment").length > 0 && S.start.pull ? "Your comment goes out" : "Your decisions are saved";
      words += send.hold ? ` ${SECONDS} seconds after you’re done typing.` : " in a few seconds.";
      actions = [action("Undo", "U", takeBack, true)];
    } else if (send?.state === "sending") words = "Sending it.";
    else if (send?.state === "tried") {
      words = "In a real check it would be out now. This is a recording, so nothing was sent.";
      actions = [action("Decide again", "", () => { Object.assign(S, { choices: new Map(), order: [], drafts: new Map(), reasons: new Map(), send: undefined, sel: undefined }); refresh("data"); }, true)];
    }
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
        actions.push(action(`Go to finding ${next}`, "", () => open({ kind: "finding", id: rest[0].id }), true));
      } else if (served) actions.push(action("Check another pull request", "/", typeLink, true));
    }
    if (!words) {
      const all = surprises().length;
      words = S.decided ? (S.decided.link ? "The comment is posted." : "Your decisions are saved.") : all === 0 ? "Nothing to decide." : `${S.choices.size} of ${all} decided.`;
      if (all > 0 && !S.decided) more = replaying ? " It’s a recording, so nothing is posted." : " Nothing is posted without you.";
    } else if (S.order.length > 0 && !isOver() && !S.writing && !waiting) undo = true;
  }
  $("say").setAttribute("aria-live", now === "running" ? "off" : "polite");
  fill($("say"), JSON.stringify([words, more, undo, waiting]), () => [
    waiting ? drawn(`<svg class="clock" viewBox="0 0 26 26" aria-hidden="true"><circle cx="13" cy="13" r="10"/><circle id="left" cx="13" cy="13" r="10" style="stroke-dashoffset:0"/></svg>`) : null,
    el("span", {}, words, el("span", { className: "big muted", textContent: more })),
    undo ? button("Undo", "undo", takeBack, { className: "link" }) : null,
  ]);
  if (waiting) requestAnimationFrame(() => requestAnimationFrame(() => { const left = $("left"); if (left) left.style.strokeDashoffset = send.hold ? 0 : 63 * (1 - (send.left - 1) / SECONDS); }));
  fill($("actions"), JSON.stringify([actions.map((one) => [one.className, one.textContent]), S.sel?.id, now]), () => actions);
}

// ---------- a way around, for the first result ----------
const TOUR = [
  { at: () => strip, say: ["Each mark is one input.", "Both versions ran with it. Tall marks came out different: red ones nobody mentioned, gold ones were promised."] },
  { at: () => document.querySelector(".evidence"), say: ["This is the proof.", "The same code on both versions, and what came out. Copy the script and run it yourself."] },
  { at: () => $("dock"), say: ["You decide.", "Nothing is posted without you, and after your last decision you still have five seconds to undo it."] },
];
let tour = -1;
let toured = false;
function hasSeenTour() {
  try { return toured || Boolean(localStorage.getItem("two-ravens-tour")); } catch { return toured; }
}
/** The ravens fly to a part of the page and say what it is. After the last one, or with -1, they go home. */
function lead(step) {
  tour = step >= TOUR.length ? -1 : step;
  toured = true;
  try { localStorage.setItem("two-ravens-tour", "seen"); } catch {}
  if (tour === 0 && S.sel?.kind !== "finding" && surprises().length > 0) open({ kind: "finding", id: surprises()[0].id });
  if (tour >= 0 && tour !== 2) {
    const { top } = TOUR[tour].at().getBoundingClientRect();
    if (top < (innerWidth < 960 ? 290 : 170) || top > innerHeight - 260) scrollTo({ top: Math.max(0, scrollY + top - (innerWidth < 960 ? 300 : 230)), behavior: lessMotion.matches ? "auto" : "smooth" });
  }
  S.hover = -1;
  refresh("here");
  requestAnimationFrame(() => requestAnimationFrame(() => (tour >= 0 ? $("ways").firstChild : $("page"))?.focus({ preventScroll: true })));
}

// ---------- looking around ----------
const peek = (owner) => { S.peek = owner; refresh("marks"); };
/** Opens a finding or a promise at its first mark. */
function choose(sel, at) {
  const [first = -1] = S.of.get(ownerOf(sel)) ?? [];
  Object.assign(S, { sel, cur: at ?? first, near: false, tab: "result", example: 0, writing: false, copied: "" });
}
function open(item) {
  choose(item);
  S.message = "";
  refresh("marks");
}
/** On a narrow page the evidence stands far below the lists. */
function showEvidence() {
  const box = document.querySelector(".evidence");
  if (box.getBoundingClientRect().left < 60 && innerWidth < 960) requestAnimationFrame(() => requestAnimationFrame(() => box.scrollIntoView({ block: "start", behavior: lessMotion.matches ? "auto" : "smooth" })));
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
  else if (S.sel?.kind === "mark" || !S.report) pin(Math.max(0, Math.min(S.marks.n - 1, S.cur + by)));
  else return;
  lookClosely();
}
/** Without a pointer the lens shows up for a moment. */
let looking;
function lookClosely() {
  Object.assign(S, { seen: true, near: true });
  clearTimeout(looking);
  looking = setTimeout(() => { S.near = false; refresh("here"); }, 1600);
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
  return S.place && markAt(S.place, event.clientX - box.left, event.clientY - box.top);
};
strip.addEventListener("pointermove", (event) => {
  if (phase() === "running" || S.marks.n === 0) return;
  S.touch = event.pointerType === "touch";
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
$("reader").addEventListener("input", (event) => { if (phase() !== "running" && S.marks.n > 0) { pin(Number(event.target.value)); lookClosely(); } });
new ResizeObserver(() => { if (S.place && strip.clientWidth && strip.clientWidth !== S.place.width) { arrange(); refresh("marks"); } }).observe(strip);
new ResizeObserver(() => refresh("here")).observe($("ask"));
document.addEventListener("pointerdown", (event) => { if (!event.target.closest("button,input,a,label,summary,pre,[popover],[tabindex='0']")) $("page").focus({ preventScroll: true }); });

// ---------- deciding ----------
function write() {
  if (S.sel?.kind !== "finding" || S.choices.has(S.sel.id) || isOver()) return;
  Object.assign(S, { writing: true, preview: false, tab: "result" });
  refresh("view");
  requestAnimationFrame(() => requestAnimationFrame(() => {
    $("draft")?.focus({ preventScroll: true });
    $("draft")?.setSelectionRange(0, 0);
    $("draft-name")?.scrollIntoView({ block: "start", behavior: lessMotion.matches ? "auto" : "smooth" });
  }));
}
/** Back up to the marks, when a long comment has pushed them out of sight. */
function backUp() {
  if (strip.getBoundingClientRect().top < 160) scrollTo({ top: 0, behavior: lessMotion.matches ? "auto" : "smooth" });
}
function decide(how) {
  if (S.sel?.kind !== "finding" || S.choices.has(S.sel.id) || isOver()) return;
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
  if (replaying) {
    S.send = { state: "tried" };
    if (decisions("comment").length > 0) ravens.carry();
    return refresh("view");
  }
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
  if (isOver()) return;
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
const tell = (error) => { S.message = curly(error.message); refresh("view"); };

async function check(link) {
  if (S.starting) return;
  if (!served) return go("?replay=example");
  if (phase() === "running") return tell(new Error("This check is still running. Stop it first, or wait for it."));
  if (!link) {
    S.message = "Paste a link to a pull request first.";
    refresh("view");
    return typeLink();
  }
  Object.assign(S, { starting: true, message: "Downloading both versions." });
  refresh("view");
  try {
    const { id } = await ask("api/reviews", { link: linkOf(link)?.link ?? link });
    fresh = id;
    go(`?review=${encodeURIComponent(id)}`);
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
  if (replaying) return play(replaying, true);
  const now = phase();
  if (now === "stopped" || now === "failed") resume();
  else if (now === "done" && S.start.pull) check(S.start.pull);
}

// ---------- addresses: every check and every finding has one, and Back leads back ----------
let fresh; // a check that was started just now
function go(to) {
  history.pushState(null, "", to);
  route();
  scrollTo(0, 0);
}
function route() {
  const at = new URLSearchParams(location.search);
  wanted = ["finding", "promise"].map((kind) => ({ kind, id: Number(at.get(kind)) })).find(({ id }) => id > 0);
  if (at.get("replay")) play(at.get("replay"), at.has("play"));
  else if (at.get("review")) show(at.get("review"), at.get("review") === fresh);
  else home();
  fresh = undefined;
}
addEventListener("popstate", route);
/** What is open goes into the address, so that it can be sent to somebody. */
function keepAddress() {
  if (location.search.includes("play")) return;
  const at = new URLSearchParams(replaying ? { replay: replaying } : { review: S.start.id });
  if (["finding", "promise"].includes(S.sel?.kind)) at.set(S.sel.kind, S.sel.id);
  if (location.search !== `?${at}`) history.replaceState(null, "", `?${at}`);
}
let source;
/** Nothing of the last check goes on. */
function leave() {
  source?.close();
  clearInterval(clock);
  tour = -1;
  replaying = undefined;
}
function home() {
  leave();
  S = blank();
  $("link").value = "";
  listEarlier();
  refresh("data");
  // On a phone the keyboard would cover half of the page.
  if (matchMedia("(hover:hover)").matches) requestAnimationFrame(() => requestAnimationFrame(typeLink));
}
function show(id, isNew = false) {
  leave();
  S = Object.assign(blank(), { opening: true });
  if (isNew) S.expecting = Date.now() + 8000;
  source = new EventSource(`api/reviews/${encodeURIComponent(id)}/events`);
  source.addEventListener("start", (message) => {
    const start = JSON.parse(message.data);
    if (S.expecting > Date.now()) setTimeout(() => refresh("data"), S.expecting - Date.now() + 100);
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
    if (source.readyState === EventSource.CLOSED && !S.start) {
      S = blank();
      history.replaceState(null, "", "./");
      S.message = "There is no such check.";
      refresh("data");
    }
    else if (S.start) tell(new Error("The server doesn’t answer. Start it again with: npm start"));
  };
  refresh("data");
}

/** Shows a recording: its end at once, or with `live` everything in its real order and pace, with long waits cut short. */
async function play(name, live) {
  leave();
  replaying = name;
  S = Object.assign(blank(), { opening: true });
  const mine = S;
  const tape = await fetch(`replays/${encodeURIComponent(name)}.json`).then((response) => (response.ok ? response.json() : undefined)).catch(() => undefined);
  if (S !== mine) return;
  if (!tape) {
    history.replaceState(null, "", "./");
    home();
    return tell(new Error("There is no such recording."));
  }
  Object.assign(S, { start: { ...tape.start, id: `recording of ${name}` }, opening: false, caughtUp: true, quick: !live });
  $("link").value = tape.start.pull ?? "";
  if (live) revealed = undefined;
  const wait = async (ms) => { for (let left = ms; left > 0 && !mine.quick; left -= 100) await new Promise((resolve) => setTimeout(resolve, Math.min(100, left))); };
  for (const [i, event] of tape.events.entries()) {
    if (i > 0) await wait(Math.min(1200, event.t - tape.events[i - 1].t));
    if (event.type === "worker" && event.resumed && i > 0 && !mine.quick) {
      // The moment the process was killed left no event of its own.
      S.pid = undefined;
      refresh("data");
      await wait(2800);
    }
    if (S !== mine) return;
    if (event.type === "worker") S.pid = event.pid;
    happen(event);
    if (!mine.quick) refresh("data");
  }
  refresh("data");
}

async function listEarlier() {
  const list = await fetch("api/reviews").then((response) => (response.ok ? response.json() : undefined)).catch(() => undefined);
  // A page without a server, for example on GitHub Pages, can only show recordings.
  served = list !== undefined || earlier.length > 0;
  earlier = list ?? earlier;
  refresh("view");
}

// ---------- the header and the keys ----------
const typeLink = () => { $("link").focus(); $("link").select(); };
function flipTheme() {
  const theme = document.documentElement.className === "dark" ? "light" : "dark";
  const flip = () => { document.documentElement.className = theme; };
  if (document.startViewTransition && !lessMotion.matches) {
    // The other light spreads from the button.
    const { left, top, width, height } = $("theme").getBoundingClientRect();
    const [x, y] = [left + width / 2, top + height / 2];
    const far = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    document.startViewTransition(flip).ready.then(() => document.documentElement.animate({ clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(${far}px at ${x}px ${y}px)`] }, { duration: 520, easing: "cubic-bezier(.4,0,.2,1)", pseudoElement: "::view-transition-new(root)" })).catch(() => {});
  } else flip();
  try { localStorage.setItem("two-ravens-theme", theme); } catch {}
  requestAnimationFrame(() => refresh("view"));
}
$("help").append(...KEYS.map(([text, ...keys]) => el("div", {}, text, el("span", {}, keys.map((key) => el("kbd", { textContent: key }))))));
$("help").append(button("Show me around", "around", () => { $("help").hidePopover(); lead(0); }, { className: "btn", id: "around" }));
$("help").addEventListener("beforetoggle", () => { $("around").hidden = !S.report || surprises().length === 0; });
$("theme").onclick = flipTheme;
document.querySelector(".brand").addEventListener("click", (event) => { if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey) { event.preventDefault(); go("./"); } });
$("example").onclick = () => go("?replay=example");
const pen = document.createElement("canvas").getContext("2d");
$("link").addEventListener("input", ({ target, inputType }) => {
  S.message = "";
  refresh("view");
  // Every letter is a drop on the glass, a whole link is a wave.
  pen.font = getComputedStyle(target).font;
  const at = target.offsetLeft + Math.min(target.clientWidth, pen.measureText(target.value.slice(0, target.selectionStart ?? undefined)).width);
  const much = inputType === "insertFromPaste" ? 3 : 1;
  liquid?.hit(at, 34 * much, 14);
  liquid?.ring(at, target.offsetTop + target.offsetHeight / 2, 0.16 * much);
});
let stroked = 0;
$("ask").addEventListener("pointermove", ({ clientX, movementX, timeStamp }) => {
  // Drawn across the glass, the pointer pulls a small wave along.
  if (timeStamp - stroked < 36 || !movementX) return;
  stroked = timeStamp;
  liquid?.hit(clientX - $("ask").getBoundingClientRect().left, Math.min(46, Math.abs(movementX) * 2.4), 26);
}, { passive: true });
$("ask").addEventListener("pointerdown", (event) => {
  const box = $("ask").getBoundingClientRect();
  liquid?.ring(event.clientX - box.left, event.clientY - box.top, 0.5);
  liquid?.hit(event.clientX - box.left, 120, 30);
});
/** A link can be pasted anywhere on the page. */
document.addEventListener("paste", (event) => {
  if (event.target.closest?.("input,textarea")) return;
  const found = linkOf(event.clipboardData?.getData("text") ?? "");
  if (!found || !served) return;
  event.preventDefault();
  $("link").value = found.link;
  S.message = "";
  refresh("view");
  $("check").focus();
});
setInterval(() => { if (phase() === "running" && !replaying) refresh("view"); }, 1000);
$("ask").addEventListener("submit", (event) => { event.preventDefault(); check($("link").value.trim()); });
$("earlier").addEventListener("keydown", (event) => {
  const rows = [...$("earlier-list").children];
  const by = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (by) { event.preventDefault(); rows[(rows.indexOf(document.activeElement) + by + rows.length) % rows.length]?.focus(); }
  if (event.key !== "Escape") event.stopPropagation();
});
addEventListener("scroll", () => $("page").classList.toggle("scrolled", scrollY > 8), { passive: true });
let copying;
async function copy(text) {
  S.copied = await navigator.clipboard.writeText(text).then(() => "yes", () => "no");
  clearTimeout(copying);
  copying = setTimeout(() => { S.copied = ""; refresh("view"); }, 1800);
  refresh("view");
}

// The field shows a ring only to people who move with the keyboard. For the others the caret says enough.
document.addEventListener("keydown", ({ key }) => { if (key === "Tab") document.documentElement.dataset.by = "keys"; }, true);
document.addEventListener("pointerdown", () => { delete document.documentElement.dataset.by; }, true);
document.addEventListener("keydown", (event) => {
  const { tagName, type } = event.target;
  const act = (work) => { event.preventDefault(); work(); };
  if (S.writing && event.key === "Enter" && (event.metaKey || event.ctrlKey)) return act(() => decide("comment"));
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const slider = tagName === "INPUT" && type === "range";
  if ((tagName === "INPUT" && !slider) || tagName === "TEXTAREA") {
    if (event.key === "Escape") act(() => { event.target.blur(); if (S.writing) { S.writing = false; refresh("view"); } });
    return;
  }
  if (slider && event.key.startsWith("Arrow")) return;
  const key = event.key.toLowerCase();
  if (key === "?") return act(() => $("help").togglePopover());
  if (key === "escape" && tour >= 0) return act(() => lead(-1));
  if (key === "escape") return S.writing ? act(() => { S.writing = false; refresh("view"); }) : undefined;
  if (key === "t") return act(flipTheme);
  if (key === "/") return act(typeLink);
  if (key === "r") return act(again);
  if (phase() !== "done") {
    if (key === "arrowright") return act(() => turn(1));
    if (key === "arrowleft") return act(() => turn(-1));
    return;
  }
  // The arrows also scroll what has the focus, such as a long script.
  const scrolls = event.target.closest?.("pre,.diff,.draft");
  if (key === "j" || (key === "arrowdown" && !scrolls)) return act(() => walk(1));
  if (key === "k" || (key === "arrowup" && !scrolls)) return act(() => walk(-1));
  if (key === "arrowright" && !scrolls) return act(() => turn(1));
  if (key === "arrowleft" && !scrolls) return act(() => turn(-1));
  if (/^[1-9]$/.test(key)) return items()[key - 1] ? act(() => open(items()[key - 1])) : undefined;
  if (key === "u") return act(takeBack);
  if (key === "c") return act(write);
  if (key === "i") return act(() => decide("intended"));
  if (key === "s") return act(() => decide("skip"));
});

// ---------- the first look ----------
drawRidges($("ridges"));
floatingScroll();
$("sign").innerHTML = FRAMES.level.map((path, i) => `<path d="${path}" style="fill:var(--${COLOURS[i] ?? "red"})"/>`).join("");
const [brand, tools] = [document.querySelector(".brand"), document.querySelector(".tools")];
// Huginn's bubble changes its size with every mark, so it keeps the plain blur of the style sheet.
for (const one of [brand, tools, $("ask"), $("dock")]) glass(one);
for (const one of [$("earlier"), $("help")]) glass(one, { edge: 20, thick: 28, frost: 15 });
for (const one of [brand, tools, $("dock")]) gel(one);
gel($("ask"), { lean: 0, swell: 0.012, when: () => !$("ask").classList.contains("is-liquid") });
growFrom($("earlier"), $("past"));
growFrom($("help"), $("keys"));

listEarlier();
route();
refresh("data");
