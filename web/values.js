// Python results as text, taken apart for reading. Nothing is added: the parts are exactly what the check printed.

const CLOSE = { "(": ")", "[": "]", "{": "}" };

/** The items of a printed tuple, list or dict, split at its own commas. Undefined when the text isn't a complete one. */
export function itemsOf(text) {
  const whole = text.trim();
  if (!CLOSE[whole[0]] || whole.length > 20_000) return undefined;
  const open = [];
  const items = [];
  let from = 1;
  let colon = -1;
  for (let i = 0; i < whole.length; i++) {
    const letter = whole[i];
    if (letter === "'" || letter === '"') {
      const quote = whole.startsWith(letter.repeat(3), i) ? letter.repeat(3) : letter;
      let end = i + quote.length;
      while (end < whole.length && !whole.startsWith(quote, end)) end += whole[end] === "\\" ? 2 : 1;
      if (end >= whole.length) return undefined;
      i = end + quote.length - 1;
    } else if (CLOSE[letter]) open.push(CLOSE[letter]);
    else if (letter === open.at(-1)) {
      open.pop();
      if (open.length > 0) continue;
      if (i < whole.length - 1) return undefined;
      items.push([from, i, colon]);
    } else if (letter === ")" || letter === "]" || letter === "}") return undefined;
    else if (open.length === 1 && letter === ",") {
      items.push([from, i, colon]);
      [from, colon] = [i + 1, -1];
    } else if (open.length === 1 && letter === ":" && colon < 0) colon = i;
  }
  if (open.length > 0) return undefined;
  const found = items.map(([start, end, at]) => (whole[0] === "{" && at > 0 ? { key: whole.slice(start, at).trim(), text: whole.slice(at + 1, end).trim() } : { text: whole.slice(start, end).trim() })).filter(({ text: item }) => item !== "");
  return { kind: whole[0], items: found };
}

/** What a script prints at the end, or what a trial's run(x) returns, as the author wrote it: labels for the parts of the result. */
export function labelsOf(script = "") {
  const lines = script.trim().split("\n");
  const last = /^print\(([\s\S]*)\)$/.exec(lines.at(-1) ?? "")?.[1];
  const source = last === undefined || /^run\(/.test(last) ? /^\s+return (.+)$/.exec(lines.findLast((line) => /^\s+return /.test(line)) ?? "")?.[1] : last;
  if (!source) return [];
  return itemsOf(source.startsWith("(") && itemsOf(source) ? source : `(${source})`)?.items.map(({ text }) => text) ?? [];
}

/** "raised TypeError: no" and "returned 4", as the check describes what a version did. */
export function outcomeOf(text) {
  const raised = /^raised ([\w.]+): ?([\s\S]*)$/.exec(text);
  if (raised) return { error: true, label: "raises", text: `${raised[1]}: ${raised[2]}` };
  if (/^(did not finish in time|crashed the process)/.test(text)) return { error: true, text };
  return { error: false, text: text.replace(/^returned /, "") };
}

/**
 * Both results in rows, one for each part. Parts of a tuple or a dict get a row each when both versions have the same ones.
 * `changed` says which parts to look at.
 */
export function rowsOf(before, after, script) {
  const [old, now] = [outcomeOf(before), outcomeOf(after)];
  const [a, b] = [old, now].map(({ error, text }) => (error ? undefined : itemsOf(text)));
  const single = (one, other) => [{ label: one.label ?? "result", text: one.text, changed: one.text !== other.text }];
  const labels = labelsOf(script);
  const split = (one, other) => {
    const names = one.kind === "{" ? one.items.map(({ key }) => /^'([^'\\]+)'$/.exec(key)?.[1] ?? key) : one.items.map((_, i) => (labels.length === one.items.length ? labels[i] : String(i + 1)));
    return one.items.map(({ key, text }, i) => {
      const twin = !other ? undefined : one.kind === "{" ? other.items.find((item) => item.key === key) : other.items[i];
      return { label: names[i], text, changed: !twin || twin.text !== text };
    });
  };
  const fits = (one) => one && one.items.length > 1 && one.items.length <= 12 && (one.kind === "(" || (one.kind === "{" && one.items.every(({ key }) => key !== undefined)));
  if (fits(a) && fits(b) && a.kind === b.kind && (a.kind === "{" || a.items.length === b.items.length)) return [split(a, b), split(b, a)];
  return [fits(a) && now.error ? split(a) : single(old, now), fits(b) && old.error ? split(b) : single(now, old)];
}

/**
 * The lines a person would type to see it. The last one is left out when the rows below show its parts, and of a longer
 * script only the end is shown.
 */
export function callsOf(script = "") {
  const lines = script.trim().split("\n").filter((line) => line.trim() && !/^(from|import) |^#/.test(line));
  const last = /^print\(([\s\S]*)\)$/.exec(lines.at(-1) ?? "")?.[1] ?? lines.at(-1) ?? "";
  const end = (steps, result) => {
    const all = steps.length > 0 && (itemsOf(result)?.items.length ?? 0) > 1 ? steps : [...steps, result];
    return all.length <= 5 ? all : ["…", ...all.slice(-4)];
  };
  const flat = (list) => list.every((line) => !/^\s|:$|\\$/.test(line));
  const given = /^run\(([\s\S]*)\)$/.exec(last)?.[1];
  if (given === undefined) return flat(lines) ? end(lines.slice(0, -1), last) : [last];
  // run(x) is the trial's own function, so its steps say more than its name.
  const start = lines.findIndex((line) => /^def run\(\w+\):$/.test(line));
  const body = start < 0 ? [] : lines.slice(start + 1, lines.findIndex((line, i) => i > start && !/^\s/.test(line)));
  const indent = /^\s*/.exec(body[0] ?? "")[0];
  const steps = body.map((line) => (line.startsWith(indent) ? line.slice(indent.length) : line));
  const returned = /^return ([\s\S]+)$/.exec(steps.at(-1) ?? "")?.[1];
  if (!returned || !flat(steps) || steps.filter((line) => line.startsWith("return ")).length > 1) return [last];
  return end([`${/\((\w+)\)/.exec(lines[start])[1]} = ${given}`, ...steps.slice(0, -1)], itemsOf(returned) ? returned : `(${returned})`.replace(/^\(([^,]*)\)$/, "$1"));
}

/**
 * A value with the part that the other version has differently: what comes before it, the part itself, and what comes after.
 * A long value is cut around that part, unless `whole` is asked for.
 */
export function partsOf(text, other, whole = false) {
  let from = 0;
  let after = 0;
  if (other !== undefined && other !== text) {
    const most = Math.min(text.length, other.length);
    while (from < most && text[from] === other[from]) from++;
    while (after < most - from && text.at(-1 - after) === other.at(-1 - after)) after++;
  }
  // With almost nothing in common, all of it is different.
  const apart = from + after > 2 && text !== other;
  const [start, end] = apart ? [from, text.length - after] : [0, 0];
  const cut = !whole && text.length > 260;
  const first = cut && start > 150 ? start - 60 : 0;
  const last = cut ? first + 200 : text.length;
  const piece = (a, b) => text.slice(Math.max(first, a), Math.max(Math.max(first, a), Math.min(last, b)));
  return { before: (first > 0 ? "…" : "") + piece(0, start), middle: piece(start, end), after: piece(end, text.length) + (last < text.length ? "…" : ""), cut: text.length > 260 };
}
