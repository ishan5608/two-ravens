// The inputs of a check as marks: which search they belong to, which finding or promise, and where they stand.

/** The searches in the order of the strip. Muninn's comes last. */
export const SEARCHES = [
  { id: "huginn-values", name: "odd values", prefix: "odd values" },
  { id: "huginn-removed", name: "removed lines", prefix: "removed lines" },
  { id: "huginn-sizes", name: "sizes and limits", prefix: "sizes and limits" },
  { id: "huginn-state", name: "state and copies", prefix: "state and copies" },
  { id: "huginn-mixes", name: "combinations", prefix: "combinations" },
  { id: "huginn-texts", name: "text in pieces", prefix: "text in pieces" },
  { id: "huginn-closer", name: "a closer look", prefix: "closer look" },
  { id: "muninn-promises", name: "the promises", prefix: "promise" },
];
export const PROMISES = SEARCHES.length - 1;

/** The search a trial belongs to. Trials are named "search: what it looks at", or "promise 2: what it shows". */
export function searchOf(name = "") {
  if (/^promise \d+:/.test(name)) return PROMISES;
  const found = SEARCHES.findIndex(({ prefix }) => name.startsWith(`${prefix}:`));
  return found < 0 ? PROMISES - 1 : found;
}
/** The trial's own words, without the search in front. */
export const subjectOf = (name = "") => name.replace(/^[^:]{1,20}: /, "");

const LETTERS = { breaks: "b", hangs: "h", loses: "l", value: "v", adds: "a", order: "o", shape: "s", "side effect": "e", "error type": "t", "works now": "w", rounding: "r", message: "m" };
export const EFFECT_OF = Object.fromEntries(Object.entries(LETTERS).map(([effect, letter]) => [letter, effect]));
/** The same result, except for the wording of an error or the last digits of a number. */
const NEARLY = new Set(["r", "m"]);
export const isDifferent = (letter) => letter !== "." && !NEARLY.has(letter);

/**
 * All inputs in the strip's order: by search, then in the order they were tried. `owner` is the finding (above 0) or the
 * promise (below 0) that an input belongs to, where that is known.
 */
export function marksOf(trials, owners = new Map()) {
  const groups = SEARCHES.map((search, at) => ({ ...search, at, from: 0, n: 0, trials: [] }));
  for (const [id, trial] of trials) groups[searchOf(trial.name)].trials.push(id);
  const letters = [];
  const trialOf = [];
  const owner = [];
  for (const group of groups) {
    group.from = letters.length;
    for (const id of group.trials) {
      const { marks } = trials.get(id);
      const mine = owners.get(id);
      for (const [place, letter] of [...marks].entries()) {
        letters.push(letter);
        trialOf.push(id);
        owner.push(mine?.get(place) ?? mine?.get(letter) ?? 0);
      }
    }
    group.n = letters.length - group.from;
  }
  return { n: letters.length, letters, trialOf, owner, groups };
}

/**
 * Which inputs belong to which finding or promise. The check saves an example and a count for each, but no list, so this
 * looks for the trial the example came from and counts its marks of that kind. Only an exact match counts: when a trial has
 * more of them, or two findings claim the same ones, nobody can say which is which, and they stay unsorted.
 */
export function ownersOf(report, settled, trials) {
  const claimed = new Map(); // "trial letter" -> the finding or promise
  const shared = new Set();
  const claim = (owner, evidence) => {
    if (!evidence) return;
    const [found, another] = settled.filter(({ effect, count, x }) => effect === evidence.effect && count === evidence.count && x.slice(0, 300) === evidence.x.slice(0, 300));
    const letter = LETTERS[evidence.effect];
    if (!found || another || !letter) return;
    const marks = trials.get(found.trial)?.marks ?? "";
    if (marks.split(letter).length - 1 !== evidence.count) return;
    const key = `${found.trial} ${letter}`;
    if (claimed.has(key)) shared.add(key);
    claimed.set(key, owner);
  };
  for (const { id, evidence } of report.surprises) claim(id, evidence);
  for (const { id, kind, verdict, evidence } of report.promises) if (kind === "changes" && verdict === "kept") claim(-id, evidence);
  const owners = new Map();
  for (const [key, owner] of claimed) {
    if (shared.has(key)) continue;
    const [trial, letter] = key.split(" ");
    owners.set(Number(trial), (owners.get(Number(trial)) ?? new Map()).set(letter, owner));
  }
  return owners;
}

/** The same from what the check itself says, by the place of each mark in its trial. Newer checks record it. */
export function ownersFrom(links) {
  const owners = new Map();
  for (const { owner, trial, marks } of links) {
    if (!owners.has(trial)) owners.set(trial, new Map());
    for (const place of marks) owners.get(trial).set(place, owner);
  }
  return owners;
}

// ---------- where each mark stands ----------
const CHARACTER = 6.7; // width of one, in the 13px of the labels
/** cell: from one column to the next. row: from one line to the next. Smaller when there are very many. */
const SIZES = [{ cell: 4, row: 12, most: 10 }, { cell: 3, row: 8, most: 28 }];

/** A name in two lines, as narrow as its spaces allow. */
export function foldName(name) {
  const folds = [...name.matchAll(/ /g)].map(({ index }) => [name.slice(0, index), name.slice(index + 1)]);
  return folds.sort((a, b) => Math.max(...a.map((part) => part.length)) - Math.max(...b.map((part) => part.length)))[0] ?? [name];
}
const shown = ({ n }) => n.toLocaleString("en-US");
/** A label in one line, with its number below, or folded: narrower labels leave more room for the marks. */
const LABELS = [
  { lines: 1, letters: (group) => group.name.length + 1 + shown(group).length },
  { lines: 2, letters: (group) => Math.max(group.name.length, shown(group).length) },
  { lines: 3, letters: (group) => Math.max(...foldName(group.name).map((part) => part.length), shown(group).length) },
];
const GAP = 16;
const across = (widths) => widths.reduce((all, one) => all + one, 0) + GAP * (widths.length - 1);

/** The fewest lines in which every search has room for its marks and its label. Smaller marks when there are too many. */
function fit(groups, width, least, atLeast, live) {
  const spare = (width - across(least)) / groups.length;
  for (const size of live ? SIZES.slice(1) : SIZES) {
    // While inputs come in, every search keeps its place, from the first moment on.
    const fixed = live ? least.map((one) => Math.floor((one + spare) / size.cell) * size.cell) : undefined;
    for (let rows = atLeast; rows <= size.most || size === SIZES.at(-1); rows++) {
      const wanted = groups.map((group) => Math.ceil(group.n / rows) * size.cell);
      const widths = fixed ?? wanted.map((one, i) => Math.max(one, least[i]));
      if (live ? wanted.every((one, i) => one <= fixed[i]) : across(widths) <= width) return { size, rows, widths, height: rows * size.row };
    }
  }
}

/**
 * Wide: one band, column by column, with every search next to the other. Narrow: one block for each search. `live` keeps
 * the places of the searches steady while inputs are still coming in, and `rows` never gets smaller then.
 */
export function layout(marks, width, { live = false, rows: atLeast = 5 } = {}) {
  const groups = live ? marks.groups : marks.groups.filter(({ n }) => n > 0);
  if (groups.length === 0) return { wide: true, width, height: 0, cell: 4, row: 12, rows: atLeast, lines: 1, at: [], X: [], Y: [] };
  let best;
  if (width >= 680) {
    for (const { lines, letters } of LABELS) {
      const least = groups.map((group) => Math.ceil(letters(group) * CHARACTER) + 2);
      if (across(least) > width * (live ? 0.8 : 1) || (live && lines === 1)) continue;
      const found = { lines, ...fit(groups, width, least, atLeast, live) };
      if (!best || found.height + (found.lines - best.lines) * 20 < best.height) best = found;
      if (best.height <= 130 || live) break;
    }
  }
  const at = [];
  let { size = marks.n > 1500 ? SIZES[1] : SIZES[0], rows = atLeast, height = 0, lines = 1 } = best ?? {};
  if (best) {
    const between = live ? GAP : groups.length > 1 ? Math.floor((width - best.widths.reduce((all, one) => all + one, 0)) / (groups.length - 1)) : 0;
    let x = 0;
    groups.forEach((group, i) => {
      at.push({ group, x, y: 0, rows, columns: Math.ceil(group.n / rows), width: best.widths[i] });
      x += best.widths[i] + between;
    });
  } else {
    const columns = Math.floor(width / size.cell);
    let y = 24;
    for (const group of groups) {
      const deep = Math.max(1, Math.ceil(group.n / columns));
      at.push({ group, x: 0, y, rows: deep, columns: Math.ceil(group.n / deep) });
      y += deep * size.row + 34;
    }
    height = y - 34;
  }
  const X = new Float32Array(marks.n);
  const Y = new Float32Array(marks.n);
  for (const { group, x, y, rows: deep } of at) {
    for (let i = 0; i < group.n; i++) {
      X[group.from + i] = x + Math.floor(i / deep) * size.cell;
      Y[group.from + i] = y + (i % deep) * size.row + size.row / 2;
    }
  }
  return { wide: Boolean(best), width, height, cell: size.cell, row: size.row, rows, lines, at, X, Y };
}

/**
 * One path for all marks that `wanted` lets through: short for the same result, tall for a different one. With `within`,
 * only for the ones in that part of the strip. Lines with round ends start and end half their width earlier.
 */
export function pathOf(marks, place, tall, wanted, within) {
  const { X, Y, cell, row, at } = place;
  const large = cell === 4;
  const round = large || within ? (large ? 1.5 : 1) : 0;
  within ??= { left: 0, right: place.width, top: 0, bottom: place.height };
  const parts = [];
  for (const { group, x, rows, columns } of at) {
    const [first, last] = [Math.max(0, Math.floor((within.left - x) / cell)), Math.min(columns - 1, Math.floor((within.right - x) / cell))];
    for (let i = group.from + first * rows; i < Math.min(group.from + (last + 1) * rows, group.from + group.n); i++) {
      if (Y[i] + row / 2 <= within.top || Y[i] - row / 2 >= within.bottom || !wanted(i)) continue;
      const up = Math.floor((i - group.from) / rows) % 2;
      if (tall) parts.push(`M${X[i] + (large ? 2.5 : 1)} ${Y[i] - row / 2 + 1 + round}v${row - 2 - 2 * round}`);
      else parts.push(large ? `M${X[i] + 2} ${Y[i] - (up ? 0 : 2)}v2` : `M${X[i] + 0.5} ${Y[i] - (up ? 1 : 2) + round / 2}v${3 - round}`);
    }
  }
  return parts.join("");
}

/** The mark under a point of the strip, or the nearest one within reach. */
export function markAt(place, x, y, reach = 30) {
  let best;
  let near = reach;
  for (const one of place.at) {
    const far = Math.max(one.x - x, 0, x - one.x - one.columns * place.cell) + Math.max(one.y - y, 0, y - one.y - one.rows * place.row);
    if (one.group.n > 0 && far < near) [near, best] = [far, one];
  }
  if (!best) return undefined;
  const column = Math.max(0, Math.min(best.columns - 1, Math.floor((x - best.x) / place.cell)));
  const line = Math.max(0, Math.min(best.rows - 1, Math.floor((y - best.y) / place.row)));
  return best.group.from + Math.min(best.group.n - 1, column * best.rows + line);
}
