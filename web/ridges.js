// The land behind the page: a few ridges in the fog, always the same ones. It gives the glass something to bend.

const SVG = "http://www.w3.org/2000/svg";
const [WIDE, HIGH, STEP] = [1600, 900, 8];

/** Numbers that look random but are the same on every visit. */
const dice = (seed) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

/** The height of a ridge at every step: a few large hills, with smaller ones on them. */
function ridge(seed, rough) {
  const roll = dice(seed);
  const waves = [1, 2.3, 4.7, 9.1, 19, 41].map((often, i) => ({ often, size: rough ** i, shift: roll() * 2 * Math.PI, sharp: i > 0 && i < 4 }));
  return Array.from({ length: WIDE / STEP + 1 }, (_, i) => {
    const at = (i * STEP) / WIDE;
    return waves.reduce((sum, { often, size, shift, sharp }) => {
      const wave = Math.sin(at * often * 2 * Math.PI + shift);
      return sum + size * (sharp ? 1 - 2 * Math.abs(wave) : wave);
    }, 0);
  });
}

// From the farthest to the nearest: where it stands, how high its hills are, and how rough.
const RIDGES = [[7, 470, 46, 0.42], [23, 560, 58, 0.46], [51, 665, 62, 0.44], [90, 775, 52, 0.48]];

/** Banks of fog between the ridges. They drift, very slowly. */
const FOG = [[430, 90, 34, 150], [560, 80, -46, 190], [690, 100, 40, 230]];

const pathOf = ([seed, stands, high, rough]) => `M0 ${HIGH}L${ridge(seed, rough).map((up, at) => `${at * STEP} ${Math.round((stands - up * high) * 10) / 10}`).join("L")}L${WIDE} ${HIGH}z`;
const fogOf = (i) => {
  const [at, high] = FOG[i];
  return [260, 820, 1390].map((x, n) => ({ x: x + i * 130, y: at + n * 14, rx: 420 - n * 40, ry: high - n * 8 }));
};

/** The same land on a canvas of this size, so that the liquid glass can bend it. */
export function paintLand(context, width, height) {
  const style = getComputedStyle(document.documentElement);
  const colour = (name) => style.getPropertyValue(`--${name}`).trim();
  const fade = (gradient, ...stops) => { for (const [at, one] of stops) gradient.addColorStop(at, one); return gradient; };
  // A canvas fades through the colour it ends with, so that has to be the same one.
  const gone = (name) => colour(name).replace(/\/[^)]*\)/, "/0)");
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.fillStyle = fade(context.createLinearGradient(0, 0, 0, height), [0.2, colour("sky")], [0.6, colour("fog")]);
  context.fillRect(0, 0, width, height);
  // The light at the top is an ellipse: a circle in a stretched space.
  context.setTransform(width * 0.7, 0, 0, height * 0.46, width / 2, 0);
  context.fillStyle = fade(context.createRadialGradient(0, 0, 0, 0, 0, 1), [0, colour("moon")], [1, gone("moon")]);
  context.fillRect(-1, 0, 2, 1);
  const scale = Math.max(width / WIDE, height / HIGH);
  const place = [scale, 0, 0, scale, (width - WIDE * scale) / 2, height - HIGH * scale];
  const banks = [...document.querySelectorAll("#ridges .bank")];
  RIDGES.forEach((one, i) => {
    context.setTransform(...place);
    const path = new Path2D(pathOf(one));
    context.fillStyle = fade(context.createLinearGradient(0, one[1] - one[2] * 1.6, 0, HIGH), [0, colour(`ridge-${i}`)], [1, colour("fog")]);
    context.fill(path);
    if (!FOG[i]) return;
    const drift = banks[i] ? new DOMMatrix(getComputedStyle(banks[i]).transform).e : 0;
    for (const { x, y, rx, ry } of fogOf(i)) {
      context.setTransform(...place);
      context.transform(rx, 0, 0, ry, x + drift, y);
      context.fillStyle = fade(context.createRadialGradient(0, 0, 0, 0, 0, 1), [0, colour("mist")], [1, gone("mist")]);
      context.fillRect(-1, -1, 2, 2);
    }
  });
  context.setTransform(1, 0, 0, 1, 0, 0);
}

export function drawRidges(svg) {
  svg.setAttribute("viewBox", `0 0 ${WIDE} ${HIGH}`);
  svg.setAttribute("preserveAspectRatio", "xMidYMax slice");
  svg.innerHTML = `<defs>${RIDGES.map((_, i) => `<linearGradient id="ridge-${i}" x1="0" y1="0" x2="0" y2="1"><stop stop-color="var(--ridge-${i})"/><stop offset="1" stop-color="var(--fog)"/></linearGradient>`).join("")}<radialGradient id="bank"><stop stop-color="var(--mist)"/><stop offset="1" stop-color="var(--mist)" stop-opacity="0"/></radialGradient></defs>`;
  RIDGES.forEach((one, i) => {
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", pathOf(one));
    path.setAttribute("fill", `url(#ridge-${i})`);
    svg.append(path);
    if (!FOG[i]) return;
    const [, , way, seconds] = FOG[i];
    const bank = document.createElementNS(SVG, "g");
    bank.setAttribute("class", "bank");
    bank.style.cssText = `--way:${way}%;animation-duration:${seconds}s`;
    bank.innerHTML = fogOf(i).map(({ x, y, rx, ry }) => `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="url(#bank)"/>`).join("");
    svg.append(bank);
  });
}
