// Python and diffs in pieces, so that the eye finds its way. Nothing is changed: all pieces together are the text again.

const WORDS = new Set("False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield".split(" "));
const PIECE = /([rbfuRBFU]{0,2}(?:"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?))|(#[^\n]*)|(\b\d[\w.]*)|([A-Za-z_]\w*)|([\s\S])/g;

/** Each piece has a kind: "text" for strings, "note" for comments, "number", "word" for the language's own words, "name" for what gets defined, or none. */
export function piecesOf(code) {
  const pieces = [];
  let before = "";
  for (const [text, string, note, number, name] of code.matchAll(PIECE)) {
    const kind = string !== undefined ? "text" : note !== undefined ? "note" : number !== undefined ? "number" : name === undefined ? "" : WORDS.has(name) ? "word" : before === "def" || before === "class" ? "name" : "";
    if (kind === "" && pieces.at(-1)?.kind === "") pieces.at(-1).text += text;
    else pieces.push({ kind, text });
    if (text.trim()) before = text;
  }
  return pieces;
}

const QUOTES = /"""|'''/;
/** Whether these lines begin inside a long string. Its end looks like a start, but there is no colon or bracket before it. */
function beginsInside(lines) {
  const at = lines.findIndex((line) => QUOTES.test(line));
  if (at < 0) return undefined;
  const quote = QUOTES.exec(lines[at])[0];
  const [before, ...after] = lines[at].split(quote);
  if (after.length !== 1 || after[0].trim() || /[=([{,:]\s*[rbfuRBFU]{0,2}$/.test(before)) return undefined;
  const above = lines.slice(0, at).findLast((line) => line.trim());
  return !before.trim() && above !== undefined && /[:([{,=]\s*(#.*)?$/.test(above) ? undefined : quote;
}

/** The pieces of each line. A string over many lines stays one, also when its start lies above the first of them. */
export function piecesOfLines(lines) {
  const quote = beginsInside(lines);
  const all = [[]];
  for (const { kind, text } of piecesOf(`${quote ? `${quote}\n` : ""}${lines.join("\n")}`)) {
    text.split("\n").forEach((part, i) => {
      if (i > 0) all.push([]);
      if (part) all.at(-1).push({ kind, text: part });
    });
  }
  return quote ? all.slice(1) : all;
}

/** Colours the lines of a diff, each part of a file as a whole: once as it was, once as it is now. */
export function withPieces(lines) {
  const parts = [[]];
  for (const line of lines) {
    if (line.kind === "part" || line.kind === "file") parts.push([]);
    else parts.at(-1).push(line);
  }
  const pieces = new Map();
  for (const part of parts) {
    for (const other of ["put", "cut"]) {
      const side = part.filter(({ kind }) => kind !== other);
      piecesOfLines(side.map(({ text }) => text)).forEach((one, i) => pieces.set(side[i], one));
    }
  }
  return lines.map((line) => (pieces.has(line) ? { ...line, pieces: pieces.get(line) } : line));
}

/** The lines of a diff with their numbers in the old and in the new file. */
export function linesOfDiff(diff) {
  const lines = [];
  let [old, now, from] = [0, 0, ""];
  let inside = false; // in a part with numbers, where a line may start with anything
  for (const line of diff.split("\n")) {
    const part = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(line);
    if (part) {
      [old, now, inside] = [Number(part[1]), Number(part[2]), true];
      lines.push({ kind: "part", text: part[3] });
    } else if (line.startsWith("diff --git ")) inside = false;
    else if (!inside && line.startsWith("--- ")) from = line.slice(4).replace(/^a\//, "");
    else if (!inside && line.startsWith("+++ ")) lines.push(line === "+++ /dev/null" ? { kind: "file", text: `${from}, removed` } : { kind: "file", text: line.slice(4).replace(/^b\//, "") });
    else if (!inside || line.startsWith("\\")) continue;
    else if (line[0] === "+") lines.push({ kind: "put", now: now++, text: line.slice(1) });
    else if (line[0] === "-") lines.push({ kind: "cut", old: old++, text: line.slice(1) });
    else if (line !== "") lines.push({ kind: "same", old: old++, now: now++, text: line.slice(1) });
  }
  return lines;
}
