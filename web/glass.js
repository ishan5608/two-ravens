// Glass for the controls that float above the page. The style sheet gives every browser its blur, tint and bright rim.
// This adds what a thick piece of glass does: its curved edge bends the light, by the law of refraction, and stays clear,
// while its middle is frosted.

const SVG = "http://www.w3.org/2000/svg";
const make = (tag, attributes, ...children) => {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children);
  return node;
};
const shelf = make("svg", { width: 0, height: 0, "aria-hidden": "true", style: "position:absolute" });
document.body.append(shelf);

/**
 * How far aside one sees through the edge, in px, for every px from the rim inwards. The edge is a quarter of a squircle:
 * steep at the rim, flat at its end. Snell's law with 1.5 for glass gives the angle, the thickness the distance.
 */
export function refraction(edge, thick, gap = 0) {
  return Float32Array.from({ length: Math.ceil(edge) + 2 }, (_, inside) => {
    const u = 1 - Math.min(1, (inside + 0.35) / edge);
    const slope = Math.min(5, ((thick / edge) * u ** 3) / Math.max(1 - u ** 4, 0.002) ** 0.75);
    const falls = Math.atan(slope);
    return Math.tan(falls - Math.asin(Math.sin(falls) / 1.5)) * (thick * Math.max(1 - u ** 4, 0) ** 0.25 + gap);
  });
}

/**
 * Two pictures of a rounded shape. The first says where each pixel looks instead of straight through: red left or right,
 * green up or down, the middle tone not at all. `zoom` enlarges what lies under it, like a lens. The second is opaque at the
 * rim and clear in the middle.
 */
function pictures(width, height, radius, { edge, thick, gap, zoom = 1 }) {
  const aside = refraction(edge, thick, gap);
  const lens = 1 - 1 / zoom;
  const most = Math.max(...aside) + Math.max(width, height) * 0.5 * lens;
  const [bends, rim] = [0, 1].map(() => Object.assign(document.createElement("canvas"), { width, height }));
  const [a, b] = [bends, rim].map((canvas) => canvas.getContext("2d"));
  const [map, mask] = [a.createImageData(width, height), b.createImageData(width, height)];
  const round = Math.min(radius, width / 2, height / 2);
  for (let y = 0, at = 0; y < height; y++) {
    for (let x = 0; x < width; x++, at += 4) {
      const [px, py] = [x + 0.5 - width / 2, y + 0.5 - height / 2];
      const [qx, qy] = [Math.abs(px) - width / 2 + round, Math.abs(py) - height / 2 + round];
      let [nx, ny, inside] = [0, 0, 0];
      if (qx > 0 && qy > 0) {
        const far = Math.hypot(qx, qy);
        [nx, ny, inside] = [(qx / far) * Math.sign(px), (qy / far) * Math.sign(py), round - far];
      } else if (qx > qy) [nx, inside] = [Math.sign(px), round - qx];
      else [ny, inside] = [Math.sign(py), round - qy];
      const deep = Math.max(0, inside);
      const step = Math.floor(deep);
      const far = deep < edge ? aside[step] + (aside[step + 1] - aside[step]) * (deep - step) : 0;
      map.data.set([128 - ((nx * far + px * lens) / most) * 127, 128 - ((ny * far + py * lens) / most) * 127, 128, 255], at);
      const clear = Math.max(0, Math.min(1, (edge * 0.9 - inside) / (edge * 0.55)));
      mask.data.set([255, 255, 255, 255 * clear * clear * (3 - 2 * clear)], at);
    }
  }
  a.putImageData(map, 0, 0);
  b.putImageData(mask, 0, 0);
  return { bends: bends.toDataURL(), rim: rim.toDataURL(), scale: most * (256 / 127) };
}

/** A filter that shows what lies behind a piece of glass of this size. With `frost`, its middle is blurred by so much. */
export function bendingFilter(id, { width, height, radius, edge, thick = edge, gap = 6, zoom = 1, frost = 0 }) {
  shelf.querySelector(`#${id}`)?.remove();
  const { bends, rim, scale } = pictures(width, height, radius, { edge, thick, gap, zoom });
  const whole = { x: 0, y: 0, width, height };
  const filter = make("filter", { id, ...whole, filterUnits: "userSpaceOnUse", primitiveUnits: "userSpaceOnUse", "color-interpolation-filters": "sRGB" },
    make("feImage", { href: bends, ...whole, preserveAspectRatio: "none", result: "bends" }),
    make("feDisplacementMap", { in: "SourceGraphic", in2: "bends", scale, xChannelSelector: "R", yChannelSelector: "G", result: "bent" }));
  // The directions come in 256 steps. A breath of blur hides them.
  filter.append(make("feGaussianBlur", { in: "bent", stdDeviation: frost > 0 ? 0.8 : 0.35, result: "smooth" }));
  if (frost > 0) {
    filter.append(
      make("feImage", { href: rim, ...whole, preserveAspectRatio: "none", result: "rim" }),
      make("feComposite", { in: "smooth", in2: "rim", operator: "in", result: "edge" }),
      make("feGaussianBlur", { in: "SourceGraphic", stdDeviation: frost, edgeMode: "duplicate", result: "frost" }),
      make("feMerge", {}, make("feMergeNode", { in: "frost" }), make("feMergeNode", { in: "edge" })),
    );
  }
  shelf.append(filter);
}

// Behind an element only Chromium can apply such a filter. Others say they can, and then draw nothing.
export const canBend = Boolean(navigator.userAgentData?.brands.some(({ brand }) => brand === "Chromium"));
let made = 0;
const all = [];

/** Keeps the glass of a floating element in step with its size. */
export function glass(element, { edge = 14, thick = 19, frost = 7 } = {}) {
  all.push(element);
  if (!canBend) return;
  const id = `glass-${++made}`;
  let size = "";
  new ResizeObserver(() => {
    const { offsetWidth: width, offsetHeight: height } = element;
    if (!width || !height || size === `${width} ${height}` || element.classList.contains("grows")) return;
    size = `${width} ${height}`;
    bendingFilter(id, { width, height, radius: parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0, edge: Math.min(edge, height / 2 - 1), thick, gap: 8, frost });
    element.style.setProperty("--bend", `url(#${id})`);
    element.classList.add("bends");
  }).observe(element);
}

// The light comes from the pointer: every piece of glass nearby turns its bright edge towards it.
let asked = 0;
document.addEventListener("pointermove", ({ clientX, clientY }) => {
  asked ||= requestAnimationFrame(() => {
    asked = 0;
    for (const element of all) {
      const { left, top, width, height } = element.getBoundingClientRect();
      if (!width) continue;
      const [x, y] = [clientX - left, clientY - top];
      const far = Math.hypot(Math.max(-x, 0, x - width), Math.max(-y, 0, y - height));
      if (far > 260) {
        if (element.style.getPropertyValue("--tilt")) element.style.removeProperty("--tilt");
        continue;
      }
      element.style.setProperty("--x", `${Math.round(x)}px`);
      element.style.setProperty("--y", `${Math.round(y)}px`);
      // In a wide piece the light still wanders evenly from corner to corner.
      element.style.setProperty("--tilt", `${Math.round((Math.atan2((x / width - 0.5) * 2, (0.5 - y / height) * 2) * 180) / Math.PI)}deg`);
    }
  });
}, { passive: true });
