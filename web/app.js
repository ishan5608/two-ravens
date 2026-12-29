// The screen draws what the review says about itself: events that arrive live, or a recording of them.
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children.filter((child) => child != null)); return node; };

const TRACKS = [
  ["huginn-values", "odd values", "None, empty, other types"], ["huginn-removed", "removed lines", "who needed the old code?"],
  ["huginn-sizes", "sizes and limits", "nothing, one, thousands"], ["huginn-state", "state and copies", "used twice, copied, changed"],
  ["huginn-mixes", "combinations", "options that meet"], ["huginn-texts", "text in pieces", "quotes, case, comments"],
  ["muninn-promises", "the promises", "does it do what it says?"], ["huginn-closer", "a closer look", "what nobody reached yet"],
];
const PREFIX = { "odd values": 0, "removed lines": 1, "sizes and limits": 2, "state and copies": 3, combinations: 4, "text in pieces": 5, "closer look": 7 };
const trackOf = (name) => (/^promise \d+:/.test(name) ? 6 : PREFIX[name.split(":")[0]] ?? 7);
const EFFECT = { b: "breaks", h: "hangs", l: "loses something", v: "different result", a: "has something more", o: "different order", s: "different form", e: "different side effect", t: "different error", w: "works now", r: "different rounding", m: "different wording" };
const LOUD = new Set(["b", "h", "l", "v", "a", "o", "e", "t", "w", "s"]);
const STEPS = {
  context: "code read", "huginn-values": "odd values", "huginn-removed": "removed lines", "huginn-sizes": "sizes", "huginn-state": "state", "huginn-mixes": "combinations", "huginn-texts": "text",
  "muninn-promises": "promises", flight: "first flight", "huginn-closer": "closer look", "second-flight": "second flight", settle: "confirmed", "muninn-fit": "three votes", evidence: "scripts", "muninn-judge": "judged", report: "report", comment: "decided",
};

let state;
function fresh() {
  state = {
    start: undefined, report: undefined, decided: undefined, pid: undefined, pidSeen: false, dead: false, waiting: false,
    trials: new Map(), // id -> { track, name, code, marks, reports }
    birds: TRACKS.map(() => "perch"), // perch: waiting for its trials, away: running them, home: done
    steps: new Map(), shown: TRACKS.map(() => 0), choices: new Map(),
  };
  document.body.className = "";
}
fresh();

// ---------- what happens ----------
const say = (text) => { $("now").textContent = text; };
const count = (n, one, many = `${one}s`) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;

function happen(event, live) {
  switch (event.type) {
    case "worker":
      state.dead = false;
      state.lastPid = event.pid;
      for (const step of event.kept) state.steps.set(step, "kept");
      if (event.resumed && live) say(`Going on where it stopped: ${count(event.kept.length, "finished step")} read back from disk.`);
      break;
    case "say": if (live) say(event.text); break;
    case "context": if (!state.report && state.trials.size === 0) say("Seven agents are writing trials, each with its own way to break the change."); state.birds = state.birds.map((bird, i) => (i < 7 && bird === "perch" ? "away" : bird)); break;
    case "bird": { const track = TRACKS.findIndex(([id]) => id === event.bird); if (state.birds[track] !== "home") state.birds[track] = "back"; break; }
    case "promises": state.birds[6] = state.birds[6] === "home" ? "home" : "back"; state.claims = event.claims; promises(); break;
    case "trials":
      for (const { id, name, code } of event.trials) state.trials.set(id, { track: trackOf(name), name, code, marks: "", reports: [] });
      for (const { track } of state.trials.values()) if (event.trials.some(({ name }) => trackOf(name) === track)) state.birds[track] = "flying";
      say(`Running ${count(event.trials.length, "trial")} on the old and the new version, each input in a process of its own.`);
      break;
    case "inputs": { const trial = state.trials.get(event.trial); if (trial) trial.marks += event.marks; break; }
    case "flight":
      // Complete on its own, so that a review read back from disk shows its tracks too.
      for (const { trial, name, code, marks, differences, problem } of event.reports) {
        const known = state.trials.get(trial);
        state.trials.set(trial, { track: known?.track ?? trackOf(name), name: name ?? known.name, code: code ?? known.code, marks: marks ?? known.marks, reports: differences, problem });
      }
      state.birds = state.birds.map((bird, i) => (bird === "flying" || bird === "back" || (event.round === 2 && i === 7) ? "home" : bird));
      if (event.round === 1) { state.birds[7] = "away"; if (!state.report) say("One bird goes back for the code that no input has reached yet."); }
      break;
    case "confirmed": if (!state.report) say(`${event.confirmed} of ${count(event.of, "difference")} came back every time. Making the examples as small as possible.`); break;
    case "settled": if (!state.report) say("Comparing what was measured with what the pull request says."); break;
    case "step": state.steps.set(event.step, event.state === "started" ? "started" : event.state); break;
    case "failed": state.dead = true; state.failed = event.text; break;
    case "report": state.report = event.report; report(); break;
    case "decided": state.decided = event; decided(); break;
  }
  numbers();
  steps();
  plug();
}

function numbers() {
  const marks = [...state.trials.values()].map((trial) => trial.marks).join("");
  $("numbers").hidden = marks.length === 0;
  $("inputs").textContent = marks.length.toLocaleString("en");
  $("differ").textContent = [...marks].filter((mark) => LOUD.has(mark)).length.toLocaleString("en");
}

function steps() {
  $("rest").hidden = state.steps.size === 0;
  const kinds = new Set(state.steps.values());
  $("stepnote").hidden = !kinds.has("kept");
  $("steps").replaceChildren(...Object.entries(STEPS).filter(([id]) => state.steps.has(id) && state.steps.get(id) !== "started").map(([id, name]) => el("li", { className: state.steps.get(id), textContent: name })));
}

function plug() {
  const saved = [...state.steps.values()].filter((step) => step !== "started").length;
  const killed = state.dead || (state.pidSeen && !state.pid && !state.report);
  document.body.classList.toggle("dead", Boolean(killed));
  $("plug").hidden = !state.pid || Boolean(state.report);
  $("again").hidden = !(killed && !state.pid) || Boolean(replaying);
  $("process").textContent = state.report ? "" : state.pid ? `Process ${state.pid} is working` : killed ? (state.failed && !state.killed ? `Stopped: ${state.failed}` : `${state.lastPid ? `Process ${state.lastPid}` : "The process"} is gone. ${count(saved, "finished step")} safe on disk.`) : "";
  if (killed && !state.failed) say("The plug is out.");
}

// ---------- the snow ----------
const canvas = $("field");
const paint = canvas.getContext("2d");
const birds = TRACKS.map(([, name, hint], i) => {
  const button = el("button", { type: "button", onclick: () => look(i) }, name, el("small", { textContent: hint }));
  const item = el("li", {}, button);
  item.insertAdjacentHTML("beforeend", '<svg viewBox="0 0 200 130" aria-hidden="true"><path class="far" d="M104 58C100 40 108 18 132 3c-4 9-5 14-5 18l12-7c-7 9-10 14-11 19l11-4c-8 8-12 15-14 24-3 8-10 13-21 14z"/><path d="M4 88l30-13c20-11 42-16 65-17 14 0 25-4 37-8 11-3 21-1 28 4l24 5c-9 4-17 6-24 6-7 11-23 19-46 22-25 3-48 1-67-2l-19 9-5-5-12 6z"/><path class="near" d="M121 66C108 50 96 24 60 2c6 10 8 15 9 20L50 10c8 11 12 17 14 23L46 25c9 10 14 17 17 24l-15-4c11 10 19 17 25 23 11 9 30 11 48-2z"/></svg>');
  $("birds").append(item);
  return item;
});
const LINES = 4;
const GAP = 11.5;
let layout = { row: 58, left: 200, cell: 9, width: 0, tracks: [] };

function place() {
  const width = canvas.clientWidth;
  const small = width < 820;
  const names = small ? 92 : 178;
  document.documentElement.style.setProperty("--names", `${names}px`);
  const side = Math.max(width * 0.04, 16);
  const row = small ? 50 : 58;
  const tracks = TRACKS.map((_, i) => [...state.trials].filter(([, trial]) => trial.track === i).map(([id, trial]) => ({ id, trial })));
  const longest = Math.max(1, ...tracks.map((list) => list.reduce((sum, { trial }) => sum + trial.marks.length, 0)));
  const left = side + names + 14;
  const cell = Math.min(12, (width - left - side - 64) / Math.ceil(longest / LINES));
  layout = { row, left, cell, width, tracks, top: 26 };
  const height = row * TRACKS.length + 26 + 16;
  const ratio = devicePixelRatio || 1;
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    canvas.style.height = `${height}px`;
  }
  paint.setTransform(ratio, 0, 0, ratio, 0, 0);
  paint.clearRect(0, 0, width, height);
}

/** A bird's footprint, walking to the right. */
function foot(x, y, size) {
  // Three long toes to the front and a short one at the back, as ravens have them.
  paint.moveTo(x - size * 0.85, y);
  paint.lineTo(x + size * 1.15, y);
  paint.moveTo(x - size * 0.35, y);
  paint.lineTo(x + size * 0.85, y - size * 0.8);
  paint.moveTo(x - size * 0.35, y);
  paint.lineTo(x + size * 0.85, y + size * 0.8);
}

const where = (track, n) => ({ x: layout.left + Math.floor(n / LINES) * layout.cell + (n % 2) * layout.cell * 0.3, y: layout.top + track * layout.row + layout.row / 2 + ((n % LINES) - (LINES - 1) / 2) * GAP });
let quiet = false; // true while old events are read in: nothing to animate then

function draw() {
  place();
  const style = getComputedStyle(document.body);
  const [ink, berry] = [style.getPropertyValue("color"), getComputedStyle($("plug")).getPropertyValue("border-top-color")];
  const size = Math.min(4.6, layout.cell * 0.46 + 0.5);
  let moving = false;
  layout.tracks.forEach((list, track) => {
    const marks = list.map(({ trial }) => trial.marks).join("");
    const goal = marks.length;
    const step = quiet ? goal : Math.max(2, Math.ceil((goal - state.shown[track]) / 14));
    state.shown[track] = Math.min(goal, state.shown[track] + step);
    if (state.shown[track] < goal) moving = true;
    const upto = state.shown[track];
    paint.beginPath();
    for (let n = 0; n < upto; n++) if (!LOUD.has(marks[n])) { const { x, y } = where(track, n); foot(x, y, size); }
    paint.strokeStyle = ink;
    paint.globalAlpha = 0.55;
    paint.lineWidth = Math.min(1.4, layout.cell * 0.18);
    paint.stroke();
    paint.beginPath();
    for (let n = 0; n < upto; n++) if (LOUD.has(marks[n])) { const { x, y } = where(track, n); foot(x, y, size * 1.25); }
    paint.strokeStyle = berry;
    paint.globalAlpha = 1;
    paint.lineWidth = Math.min(2.8, layout.cell * 0.36);
    paint.stroke();
    const item = birds[track];
    item.style.top = `${layout.top + track * layout.row}px`;
    item.style.height = `${layout.row}px`;
    const bird = state.birds[track];
    const there = state.shown[track] >= goal;
    item.className = bird === "home" && there ? "home" : bird === "perch" ? "perch" : "away";
    item.lastChild.style.transform = `translateX(${Math.round(where(track, upto).x + 4)}px)`;
    item.lastChild.style.opacity = bird === "perch" ? 0.18 : "";
  });
  if (moving) requestAnimationFrame(draw);
  else drawing = false;
}
let drawing = false;
const redraw = () => { if (!drawing) { drawing = true; requestAnimationFrame(draw); } };
new ResizeObserver(redraw).observe(canvas);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", redraw);

function under(event) {
  const box = canvas.getBoundingClientRect();
  const [x, y] = [event.clientX - box.left, event.clientY - box.top];
  const track = Math.floor((y - layout.top) / layout.row);
  if (!layout.tracks[track] || x < layout.left - 6) return undefined;
  const line = Math.max(0, Math.min(LINES - 1, Math.round((y - layout.top - track * layout.row - layout.row / 2) / GAP + (LINES - 1) / 2)));
  let n = Math.round((x - layout.left) / layout.cell) * LINES + line;
  if (n < 0 || n >= state.shown[track]) return undefined;
  for (const { trial } of layout.tracks[track]) {
    if (n < trial.marks.length) return { track, trial, mark: trial.marks[n], x, y };
    n -= trial.marks.length;
  }
  return undefined;
}
canvas.addEventListener("pointermove", (event) => {
  const hit = under(event);
  $("tip").hidden = !hit;
  if (!hit) return;
  const effect = { b: "breaks", h: "hangs", l: "loses", v: "value", a: "adds", o: "order", s: "shape", e: "side effect", t: "error type", w: "works now" }[hit.mark];
  const example = hit.trial.reports.find((report) => report.effect === effect);
  $("tip").textContent = LOUD.has(hit.mark) ? `${hit.trial.name}\n${EFFECT[hit.mark]}${example ? `, for example ${example.x}\nbefore: ${example.old}\nafter:  ${example.new}` : ""}` : `${hit.trial.name}\nBoth versions agree.`;
  const right = hit.x > layout.width * 0.62;
  Object.assign($("tip").style, { left: right ? "auto" : `${hit.x + 16}px`, right: right ? `${layout.width - hit.x + 16}px` : "auto", top: `${Math.max(4, hit.y - 20)}px` });
});
canvas.addEventListener("pointerleave", () => { $("tip").hidden = true; });
canvas.addEventListener("click", (event) => { const hit = under(event); if (hit) look(hit.track, hit.trial); });

function look(track, only) {
  const list = only ? [only] : [...state.trials.values()].filter((trial) => trial.track === track);
  $("lookname").textContent = TRACKS[track][1];
  $("lookbody").replaceChildren(...(list.length > 0 ? list.flatMap(({ name, code, marks, problem }) => [
    el("h3", { textContent: name.replace(/^[^:]+: /, "") }),
    el("p", { className: "why", textContent: problem ? `No use as it was: ${problem.slice(0, 200)}` : `${count(marks.length, "input")}, ${[...marks].filter((mark) => LOUD.has(mark)).length} gave a different result.` }),
    el("pre", { textContent: code }),
  ]) : [el("p", { textContent: "No trials here yet." })]));
  $("look").showModal();
}

// ---------- what was found ----------
const sides = ({ x, old, new: now }, input = false) => { const list = el("dl", { className: "sides" }); if (input) list.append(el("dt", { textContent: "input" }), el("dd", { textContent: x })); list.append(el("dt", { textContent: "before" }), el("dd", { textContent: old }), el("dt", { textContent: "after" }), el("dd", { className: "now", textContent: now })); return list; };
const STAMP = { kept: "Shown", broken: "Not true", "not shown": "Not shown", "not tested": "Can't be run" };

function promises() {
  const list = state.report?.promises ?? state.claims ?? [];
  $("found").hidden = false;
  $("promises").replaceChildren(...(list.length > 0 ? list.map((claim) => el("li", { className: claim.verdict === "kept" ? "kept" : claim.verdict === "broken" ? "broken" : "quietly" },
    el("blockquote", { textContent: `“${claim.quote}”` }),
    claim.verdict ? el("span", { className: "stamp", textContent: claim.kind === "keeps" && claim.verdict === "kept" ? "Nothing speaks against it" : STAMP[claim.verdict] }) : el("span", { className: "stamp", textContent: "Being tested" }),
    claim.why && claim.verdict !== "not tested" ? el("p", { className: "why", textContent: claim.why }) : null,
    claim.evidence && claim.kind === "changes" ? sides(claim.evidence, true) : null,
  )) : [el("li", {}, "It promises nothing about behaviour.")]));
  if (!state.report) $("surprises").replaceChildren(el("p", { className: "nothing", textContent: "Still looking." }));
}

function report() {
  const { headline, mood, surprises, minor, unreached, skipped, counts, note, baseSha, headSha } = state.report;
  $("headline").textContent = headline;
  document.body.classList.toggle("bad", mood === "bad");
  say("");
  promises();
  $("surprises").replaceChildren(...(surprises.length > 0 ? surprises.map((surprise) => {
    const { id, title, why, evidence, decision, wording } = surprise;
    const reason = el("input", { className: "reason", placeholder: "Why? It's remembered for the next review.", hidden: true, ariaLabel: "Why is it intended?" });
    const options = el("fieldset", { className: "options" }, ...[["comment", "Comment"], ["intended", "Intended"], ["skip", "Skip"]].map(([value, text]) => el("label", {}, el("input", { type: "radio", name: `choice-${id}`, value, onchange: () => { state.choices.set(id, { value, reason }); reason.hidden = value !== "intended"; choices(); } }), text)));
    return el("article", { className: "surprise" },
      el("h3", { textContent: title }),
      decision ? el("p", { className: "why", textContent: `You decided earlier: ${decision}` }) : why ? el("p", { className: "why", textContent: why }) : null,
      sides(evidence),
      el("pre", { textContent: evidence.script }),
      el("p", { className: "checked", textContent: [evidence.checked ? "This script ran on both versions and printed exactly this." : `Shown by the input ${evidence.x.slice(0, 160)}.`, evidence.also?.length > 0 ? `Also for ${evidence.also.slice(0, 2).map((one) => one.replace(/\s+/g, " ").slice(0, 70)).join(" and ")}.` : evidence.count > 1 ? `${evidence.count} inputs of this trial show it.` : "", wording === "supported" ? "Future AGI checked the title against the results." : wording === "replaced" ? "The agent's own title didn't match the results, so code wrote this one." : ""].filter(Boolean).join(" ") }),
      replaying || state.decided ? null : options, replaying || state.decided ? null : reason);
  }) : [el("p", { className: "nothing", textContent: `Nothing that ${count(counts.inputs, "input")} could find. ${counts.changed > 0 ? `${counts.changed.toLocaleString("en")} gave a different result, and the kinds of difference among them fit what it promises${minor.length > 0 ? " or are small" : ""}.` : "Every one of them gave the same result on both versions."}` })]));
  $("decide").hidden = surprises.length === 0 || Boolean(state.decided) || Boolean(replaying);
  choices();
  $("more").replaceChildren(...[
    minor.length > 0 ? el("h2", { textContent: "Small or unusual" }) : null,
    minor.length > 0 ? el("ul", {}, ...minor.map(({ title }) => el("li", { textContent: title }))) : null,
    unreached.length > 0 ? el("p", { textContent: `Not checked, because no input ran it: ${unreached.join(", ")}.` }) : null,
    skipped > 0 ? el("p", { textContent: `${count(skipped, "more kind")} of difference seen but not looked at closely, because there were too many.` }) : null,
    note ? el("p", { textContent: note }) : null,
    el("p", { textContent: `Old version ${baseSha.slice(0, 7)}, new version ${headSha.slice(0, 7)}. This covers what was tried. It can't prove that nothing else changed.` }),
  ].filter(Boolean));
}

function choices() {
  if (!state.report) return;
  const all = [...state.choices.values()];
  const comments = all.filter(({ value }) => value === "comment").length;
  const open = state.report.surprises.length - all.length;
  $("choice").textContent = open > 0 ? "You decide about each one. Nothing is posted without you." : comments > 0 ? `One comment about ${count(comments, "finding")} is ready.` : "Nothing to post. What you marked as intended will be remembered.";
  $("post").hidden = comments === 0 || !state.start?.pull;
  $("post").disabled = $("keep").disabled = open > 0;
  $("keep").textContent = comments > 0 ? "Save without posting" : "Done";
}

function decided() {
  const { link, body, remembered } = state.decided;
  $("decide").hidden = true;
  for (const box of document.querySelectorAll(".options, .reason")) box.hidden = true;
  $("decided").hidden = false;
  $("decided").replaceChildren(...[
    el("p", { className: "nothing" }, link ? "Posted: " : body ? "The comment is saved. This is what it says:" : "Nothing was posted.", link ? el("a", { href: link, textContent: link }) : null),
    remembered > 0 ? el("p", { textContent: `${count(remembered, "decision")} remembered for this project.` }) : null,
    body && !link ? el("pre", { textContent: body }) : null,
  ].filter(Boolean));
}

// ---------- live, or a recording ----------
let source;
let replaying;
function begin(start) {
  state.start = start;
  $("subject").replaceChildren(...(start.pull ? [el("a", { href: start.pull, textContent: start.title })] : [el("b", { textContent: start.title })]), `${start.author ? ` by ${start.author}` : ""}: ${start.description.split("\n")[0].slice(0, 160)}`);
  $("headline").textContent = "Does this pull request do what it says, and nothing else?";
  $("found").hidden = true;
  $("decided").hidden = true;
}

function open(id) {
  source?.close();
  fresh();
  redraw();
  history.replaceState(null, "", `?review=${id}`);
  source = new EventSource(`api/reviews/${id}/events`);
  source.addEventListener("start", (message) => { fresh(); begin(JSON.parse(message.data)); $("past").value = state.start.id; });
  source.addEventListener("process", (message) => {
    const { pid, waiting } = JSON.parse(message.data);
    if (pid) Object.assign(state, { lastPid: pid, dead: false, failed: undefined });
    Object.assign(state, { pid, pidSeen: true, waiting });
    plug();
  });
  source.onmessage = (message) => {
    const event = JSON.parse(message.data);
    const live = Date.now() - event.t < 4000;
    quiet = !live;
    happen(event, live);
    redraw();
  };
}

async function replay(name) {
  const { start, events } = await (await fetch(`replays/${name}.json`)).json();
  replaying = name;
  for (;;) {
    fresh();
    begin(start);
    redraw();
    for (const [i, event] of events.entries()) {
      // Real order and real pace, but long waits for a model are cut short.
      const gap = i === 0 ? 0 : Math.min(1200, event.t - events[i - 1].t);
      if (gap > 15) await new Promise((resolve) => setTimeout(resolve, gap));
      if (event.type === "worker" && event.resumed) {
        // The moment the plug was pulled left no event of its own.
        Object.assign(state, { pid: undefined, pidSeen: true, killed: true });
        plug();
        await new Promise((resolve) => setTimeout(resolve, 2800));
      }
      if (event.type === "worker") Object.assign(state, { pid: event.pid, lastPid: event.pid, pidSeen: true });
      happen(event, true);
      redraw();
    }
    return;
  }
}

async function ask(path, body) {
  const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
  const answer = await response.json();
  if (!response.ok) throw new Error(answer.error);
  return answer;
}
$("ask").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $("ask").querySelector("button");
  button.disabled = true;
  say("Downloading both versions.");
  try {
    open((await ask("api/reviews", { link: $("link").value })).id);
    past();
  } catch (error) {
    say(error.message);
  } finally {
    button.disabled = false;
  }
});
const id = () => state.start?.id;
$("plug").addEventListener("click", async () => { try { await ask(`api/reviews/${id()}/kill`); state.killed = true; } catch (error) { say(error.message); } });
$("again").addEventListener("click", async () => { state.killed = false; $("again").hidden = true; try { await ask(`api/reviews/${id()}/resume`); } catch (error) { say(error.message); } });
$("decide").addEventListener("submit", async (event) => {
  event.preventDefault();
  const chosen = (value) => [...state.choices].filter(([, choice]) => choice.value === value);
  const answer = { comment: chosen("comment").map(([number]) => number), intended: chosen("intended").map(([number, { reason }]) => ({ id: number, reason: reason.value })), post: event.submitter?.value === "post" };
  $("post").disabled = $("keep").disabled = true;
  try { await ask(`api/reviews/${id()}/decide`, answer); } catch (error) { $("choice").textContent = error.message; choices(); }
});

async function past() {
  const list = await (await fetch("api/reviews")).json().catch(() => []);
  const label = document.querySelector(".past");
  label.hidden = list.length === 0;
  $("past").replaceChildren(el("option", { value: "", textContent: "Choose" }), ...list.map(({ id: number, title }) => el("option", { value: number, textContent: title })));
  if (id()) $("past").value = id();
}
$("past").addEventListener("change", () => { if ($("past").value) open($("past").value); });

const wanted = new URLSearchParams(location.search);
if (wanted.get("replay")) replay(wanted.get("replay"));
else {
  past();
  if (wanted.get("review")) open(wanted.get("review"));
}
redraw();
