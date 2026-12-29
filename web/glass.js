// Glass for the controls that float above the page. The style sheet gives every browser its blur, tint and bright rim.
// This adds what glass does at its edges: it bends what lies behind it.

const SVG = "http://www.w3.org/2000/svg";
const make = (tag, attributes) => {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
};
const shelf = make("svg", { width: 0, height: 0, "aria-hidden": "true", style: "position:absolute" });
document.body.append(shelf);

/**
 * Where each pixel looks instead of straight through: red says how far left or right, green how far up or down, and the
 * middle tone means not at all. A rounded edge looks towards the middle, the most at the rim.
 */
function bends(width, height, radius, edge) {
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  const context = canvas.getContext("2d");
  const image = context.createImageData(width, height);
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
      const bend = (1 - Math.max(0, Math.min(1, inside / edge))) ** 1.8 * 127;
      image.data.set([128 - nx * bend, 128 - ny * bend, 128, 255], at);
    }
  }
  context.putImageData(image, 0, 0);
  return canvas.toDataURL();
}

/** A filter that bends an area of this size. */
export function bendingFilter(id, { width, height, radius, edge, depth }) {
  shelf.querySelector(`#${id}`)?.remove();
  const filter = make("filter", { id, x: 0, y: 0, width, height, filterUnits: "userSpaceOnUse", primitiveUnits: "userSpaceOnUse", "color-interpolation-filters": "sRGB" });
  filter.append(
    make("feImage", { href: bends(width, height, radius, edge), x: 0, y: 0, width, height, preserveAspectRatio: "none", result: "bends" }),
    make("feDisplacementMap", { in: "SourceGraphic", in2: "bends", scale: depth, xChannelSelector: "R", yChannelSelector: "G" }),
  );
  shelf.append(filter);
}

// Behind an element only Chromium can apply such a filter. Others say they can, and then draw nothing.
const canBend = Boolean(navigator.userAgentData?.brands.some(({ brand }) => brand === "Chromium"));
let made = 0;

/** Keeps the bending edge of a floating element in step with its size. */
export function glass(element, { edge = 26, depth = 44 } = {}) {
  // The light on it follows the pointer.
  element.addEventListener("pointermove", ({ clientX, clientY }) => {
    const { left, top } = element.getBoundingClientRect();
    element.style.setProperty("--x", `${Math.round(clientX - left)}px`);
    element.style.setProperty("--y", `${Math.round(clientY - top)}px`);
  });
  if (!canBend) return;
  const id = `glass-${++made}`;
  let size = "";
  new ResizeObserver(() => {
    const { offsetWidth: width, offsetHeight: height } = element;
    if (!width || !height || size === `${width} ${height}`) return;
    size = `${width} ${height}`;
    bendingFilter(id, { width, height, radius: parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0, edge: Math.min(edge, height / 2), depth });
    element.style.setProperty("--bend", `url(#${id})`);
    element.classList.add("bends");
  }).observe(element);
}
