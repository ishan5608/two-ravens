// Huginn and Muninn. Where they fly to comes from the check.
import { FRAMES } from "./frames.js";

const SVG = "http://www.w3.org/2000/svg";
export const COLOURS = ["rd", "rk", "rw", "rf", "rr", "rb", "rc", "rb"];

/** @param {{ perch: HTMLElement, caption: HTMLElement }} place the edge they sit on, and the words next to Huginn */
export function createRavens({ perch, caption }) {
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const birds = [{ x: null, tx: 0, lift: 0, below: 0, face: 1, f: "down", eye: true, name: "huginn", colour: "red" }, { x: null, tx: 0, lift: 0, below: 0, face: -1, f: "level", eye: true, name: "muninn", colour: "gold" }];
  let width = 0;
  let hunting = false;
  let frame = 0;
  let last = 0;
  let away = 0;

  for (const bird of birds) {
    const svg = document.createElementNS(SVG, "svg");
    for (const [key, value] of Object.entries({ viewBox: "0 0 46 36", width: 92, height: 72, "shape-rendering": "crispEdges", "aria-hidden": "true", class: `raven ${bird.name}` })) svg.setAttribute(key, value);
    for (let i = 0; i < 9; i++) {
      const path = document.createElementNS(SVG, "path");
      path.style.fill = `var(--${COLOURS[i] ?? bird.colour})`;
      if (i === 8) path.setAttribute("class", "eye");
      svg.append(path);
    }
    perch.prepend(svg);
    bird.el = svg;
  }

  const settle = (bird) => {
    bird.f = "down";
    bird.face = bird.x > width * 0.55 ? -1 : 1;
  };
  const kick = () => {
    if (frame) return;
    last = performance.now();
    frame = requestAnimationFrame(step);
  };

  function step(now) {
    frame = 0;
    const dt = Math.min(48, now - last) / 1000;
    last = now;
    let busy = hunting;
    birds.forEach((bird, i) => {
      const d = bird.tx - bird.x;
      const led = hunting && i === 0;
      if (motion.matches) {
        if (d) {
          bird.x = bird.tx;
          settle(bird);
        }
        bird.lift = bird.below = 0;
        if (bird.f[0] === "f") settle(bird);
        return;
      }
      bird.below = Math.abs(bird.below) > 1 ? bird.below * Math.max(0, 1 - dt * 5) : 0;
      if (Math.abs(d) > 2 || led || bird.below) {
        bird.x += Math.sign(d) * Math.min(Math.abs(d), Math.max(40, Math.min(Math.abs(d) * 7, 2100)) * dt);
        if (Math.abs(d) > 2) bird.face = d < 0 ? -1 : 1;
        const up = bird.high ?? (led ? 8 : Math.min(14, 4 + Math.abs(d) * 0.05));
        bird.lift += (up - bird.lift) * Math.min(1, dt * 9);
        bird.f = ["f0", "f1", "f2", "f3", "f2", "f1"][Math.floor(now / 68 + i * 2) % 6];
        busy = true;
      } else {
        bird.x = bird.tx;
        if (bird.lift > 0.6) {
          bird.lift *= Math.max(0, 1 - dt * 12);
          bird.f = "f1";
          busy = true;
        } else if (bird.f[0] === "f") {
          bird.lift = 0;
          settle(bird);
        }
      }
    });
    draw();
    if (busy) frame = requestAnimationFrame(step);
  }

  function draw() {
    for (const bird of birds) {
      if (bird.x === null) continue;
      bird.el.style.transform = `translate(${Math.round(bird.x - 43)}px, ${Math.round(bird.below - bird.lift)}px) scaleX(${bird.face})`;
      const pose = bird.f + (bird.eye ? "" : "-");
      if (bird.drawn === pose) continue;
      bird.drawn = pose;
      FRAMES[bird.f].forEach((path, i) => bird.el.children[i].setAttribute("d", i === 8 && !bird.eye ? "" : path));
    }
    const [huginn] = birds;
    const left = huginn.tx > width * 0.55;
    caption.style.transform = `translateX(${Math.round(left ? huginn.tx - 58 : huginn.tx + 58)}px)${left ? " translateX(-100%)" : ""}`;
    caption.style.maxWidth = `${Math.min(470, Math.max(200, (left ? huginn.tx : width - huginn.tx - 50) - 58))}px`;
    caption.style.textAlign = left ? "right" : "left";
    caption.style.opacity = huginn.high || Math.abs(huginn.below) > 20 || Math.abs(huginn.tx - huginn.x) > 90 ? 0 : 1;
  }

  const blink = (bird) => setTimeout(() => {
    if (!motion.matches && bird.f[0] !== "f") {
      bird.eye = false;
      draw();
      setTimeout(() => {
        bird.eye = true;
        draw();
      }, 120);
    }
    blink(bird);
  }, 2600 + Math.random() * 4200);
  birds.forEach(blink);
  motion.addEventListener("change", kick);

  // Perched ravens watch the pointer.
  document.addEventListener("pointermove", (event) => {
    if (motion.matches || hunting || !api.free || event.pointerType === "touch") return;
    const box = perch.getBoundingClientRect();
    const [x, y] = [event.clientX - box.left, event.clientY - box.top];
    let moved = false;
    for (const bird of birds) {
      if (bird.f[0] === "f" || bird.x === null) continue;
      const pose = y < -70 ? "up" : y > 74 ? "down" : "level";
      const face = Math.abs(x - bird.x) < 24 ? bird.face : x > bird.x ? 1 : -1;
      if (pose === bird.f && face === bird.face) continue;
      Object.assign(bird, { f: pose, face });
      moved = true;
    }
    if (moved) draw();
  });

  const api = {
    /** Whether they may look around. While a person reads the marks they don't. */
    free: true,
    /** Sends both to their places. In a new width they stand there at once, without flying. */
    aim(huginn, muninn, newWidth = width) {
      if (newWidth !== width) {
        width = newWidth;
        for (const bird of birds) bird.x = null;
      }
      hunting = false;
      [birds[0].tx, birds[1].tx] = [huginn, muninn];
      for (const bird of birds) {
        if (bird.x !== null) continue;
        bird.x = bird.tx;
        settle(bird);
      }
      kick();
    },
    /** Where they are on the page. */
    spot() {
      const { left, top } = perch.getBoundingClientRect();
      return birds.map(({ x, below }) => (x === null ? undefined : [left + x, top + below]));
    },
    /** Their edge is somewhere else now. They fly over from where they were. */
    come(spots) {
      const { left, top } = perch.getBoundingClientRect();
      birds.forEach((bird, i) => { if (spots[i] && bird.x !== null) [bird.x, bird.below] = [spots[i][0] - left, spots[i][1] - top]; });
      draw();
      kick();
    },
    /** Huginn stays in the air over the newest input. */
    hunt(x) {
      birds[0].tx = x;
      hunting = true;
      kick();
    },
    /** Huginn carries the comment off, then comes back. */
    carry() {
      if (motion.matches) return;
      const [huginn] = birds;
      const home = huginn.tx;
      clearTimeout(away);
      Object.assign(huginn, { tx: width + 190, high: 46 });
      kick();
      away = setTimeout(() => {
        Object.assign(huginn, { tx: home, high: undefined });
        kick();
      }, 1500);
    },
  };
  return api;
}
