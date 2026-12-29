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

export function drawRidges(svg) {
  svg.setAttribute("viewBox", `0 0 ${WIDE} ${HIGH}`);
  svg.setAttribute("preserveAspectRatio", "xMidYMax slice");
  svg.innerHTML = `<defs>${RIDGES.map((_, i) => `<linearGradient id="ridge-${i}" x1="0" y1="0" x2="0" y2="1"><stop stop-color="var(--ridge-${i})"/><stop offset="1" stop-color="var(--fog)"/></linearGradient>`).join("")}<radialGradient id="bank"><stop stop-color="var(--mist)"/><stop offset="1" stop-color="var(--mist)" stop-opacity="0"/></radialGradient></defs>`;
  RIDGES.forEach(([seed, stands, high, rough], i) => {
    const path = document.createElementNS(SVG, "path");
    const line = ridge(seed, rough).map((up, at) => `${at * STEP} ${Math.round((stands - up * high) * 10) / 10}`);
    path.setAttribute("d", `M0 ${HIGH}L${line.join("L")}L${WIDE} ${HIGH}z`);
    path.setAttribute("fill", `url(#ridge-${i})`);
    svg.append(path);
    if (!FOG[i]) return;
    const [at, high_, way, seconds] = FOG[i];
    const bank = document.createElementNS(SVG, "g");
    bank.setAttribute("class", "bank");
    bank.style.cssText = `--way:${way}%;animation-duration:${seconds}s`;
    bank.innerHTML = [260, 820, 1390].map((x, n) => `<ellipse cx="${x + i * 130}" cy="${at + n * 14}" rx="${420 - n * 40}" ry="${high_ - n * 8}" fill="url(#bank)"/>`).join("");
    svg.append(bank);
  });
}
