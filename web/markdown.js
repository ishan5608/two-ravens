// The comment's Markdown, taken apart for a preview: what a person sees on GitHub, before anything is sent there.
// It knows what our own comments use, and leaves everything else as it is.

const PART = /\\([\\`*_[\]<>|#-])|(`+)([\s\S]*?[^`])\2(?!`)|\*\*([\s\S]+?)\*\*|(?<![\w\\])_([^_\n]+)_(?!\w)|\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g;

/** A line in parts: { text } with code, bold, em or link where it's more than text. */
export function partsOf(line, style = {}) {
  const parts = [];
  const put = (text, more = {}) => {
    if (!text) return;
    const last = parts.at(-1);
    if (last && Object.keys(more).length === 0 && !last.code && !last.link && Boolean(last.bold) === Boolean(style.bold) && Boolean(last.em) === Boolean(style.em)) last.text += text;
    else parts.push({ text, ...style, ...more });
  };
  let from = 0;
  for (const match of line.matchAll(PART)) {
    const [all, escaped, , code, bold, em, link, to] = match;
    put(line.slice(from, match.index));
    from = match.index + all.length;
    if (escaped) put(escaped);
    else if (code !== undefined) put(code.replace(/^ (.*) $/, "$1"), { code: true });
    else if (bold !== undefined) parts.push(...partsOf(bold, { ...style, bold: true }));
    else if (em !== undefined) parts.push(...partsOf(em, { ...style, em: true }));
    else put(link, { link: to });
  }
  put(line.slice(from));
  return parts;
}

/** The blocks of a text: heading, code, list, small and paragraph. */
export function blocksOf(text) {
  const blocks = [];
  const lines = text.replace(/\r/g, "").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^\s{0,3}(`{3,})\s*([\w-]*)\s*$/.exec(line);
    if (fence) {
      const from = i + 1;
      do i++; while (i < lines.length && !new RegExp(`^\\s{0,3}\`{${fence[1].length},}\\s*$`).test(lines[i]));
      blocks.push({ type: "code", language: fence[2], text: lines.slice(from, i).join("\n") });
      continue;
    }
    if (!line.trim()) continue;
    const heading = /^(#{1,6}) +(.*)$/.exec(line);
    const item = /^(\s*)[-*] +(.*)$/.exec(line);
    const small = /^<sub>([\s\S]*)<\/sub>$/.exec(line.trim());
    if (heading) blocks.push({ type: "heading", level: heading[1].length, parts: partsOf(heading[2]) });
    else if (small) blocks.push({ type: "small", parts: partsOf(small[1]) });
    else if (item) {
      const one = { deep: Math.floor(item[1].length / 2), parts: partsOf(item[2]) };
      // Only right below another item: a blank line between two ends the list.
      if (blocks.at(-1)?.type === "list" && lines[i - 1]?.trim()) blocks.at(-1).items.push(one);
      else blocks.push({ type: "list", items: [one] });
    } else if (blocks.at(-1)?.type === "paragraph" && lines[i - 1]?.trim()) blocks.at(-1).parts.push(...partsOf(` ${line}`));
    else blocks.push({ type: "paragraph", parts: partsOf(line) });
  }
  return blocks;
}
