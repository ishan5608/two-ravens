// Huginn and Muninn. The drawings are Mori's, pixel by pixel. This gives them light, weight and habits.
import { FRAMES } from "./frames.js";

const SVG = "http://www.w3.org/2000/svg";
/** The parts of a drawing: far wing, body, wing, feathers, rim light, lower beak, upper beak, legs. The eye comes last. */
export const COLOURS = ["rd", "rk", "rw", "rf", "rr", "rb", "rc", "rb"];
const LEGS = 7;
const EYE = 8;
const FEATHER = "M3 0h1v2h1v3h-1v3h-1v2h-1v-3h-1v-3h1v-2h1z";
const LETTER = "M40 18h8v5h-8zM40 18l4 3 4-3";

const node = (tag, attributes, ...children) => {
  const one = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) one.setAttribute(name, value);
  one.append(...children);
  return one;
};
/** Moonlight from above, in steps of whole pixels, so that it stays a pixel drawing. */
function light(name) {
  const steps = 7;
  const stops = Array.from({ length: steps }, (_, i) => [i / steps, (i + 1) / steps].map((at) => {
    const stop = node("stop", { offset: at });
    stop.style.stopColor = `color-mix(in oklab, var(--${name}-hi) ${Math.round(100 - (i * 100) / (steps - 1))}%, var(--${name}))`;
    return stop;
  })).flat();
  return node("linearGradient", { id: `light-${name}`, gradientUnits: "userSpaceOnUse", x1: 0, y1: 8, x2: 0, y2: 29 }, ...stops);
}

const BEAT = ["f0", "f1", "f2", "f3", "f2", "f1"];
/** The drawing for a moment of the wings' beat, whatever the number. */
export const wingbeat = (beats) => BEAT[((Math.floor(beats) % BEAT.length) + BEAT.length) % BEAT.length] ?? BEAT[0];

/** @param {{ perch: HTMLElement, caption: HTMLElement }} place the edge they sit on, and the words next to Huginn */
export function createRavens({ perch, caption }) {
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const bird = (name, colour, face, f) => ({ name, colour, face, f, x: null, tx: 0, lift: 0, below: 0, wing: 0, sink: 0, eye: true, hop: undefined });
  const birds = [bird("huginn", "red", 1, "down"), bird("muninn", "gold", -1, "level")];
  let width = 0;
  let hunting = false;
  let sleeping = false;
  let frame = 0;
  let last = 0;
  let away = 0;
  let lookedAt = 0; // when a person last moved the pointer

  document.body.append(node("svg", { width: 0, height: 0, style: "position:absolute", "aria-hidden": "true" }, node("defs", {}, light("rk"), light("rw"))));
  for (const one of birds) {
    const svg = node("svg", { viewBox: "0 0 46 36", width: 92, height: 72, "shape-rendering": "crispEdges", "aria-hidden": "true", class: `raven ${one.name}` });
    one.parts = FRAMES.level.map((_, i) => {
      const path = node("path", i === EYE ? { class: "eye" } : {});
      const name = COLOURS[i] ?? one.colour;
      path.style.fill = name === "rk" || name === "rw" ? `url(#light-${name})` : `var(--${name})`;
      return path;
    });
    one.letter = node("path", { d: LETTER, class: "letter" });
    // The legs stand still while the body sinks a little, so they lie behind it.
    one.body = node("g", {}, ...one.parts.filter((_, i) => i !== LEGS), one.letter);
    svg.append(one.parts[LEGS], one.body);
    perch.prepend(svg);
    one.el = svg;
  }

  const settle = (one) => {
    one.f = sleeping || one.name === "huginn" ? "down" : "level";
    one.face = one.x > width * 0.55 ? -1 : 1;
  };
  const kick = () => {
    if (frame) return;
    last = performance.now();
    frame = requestAnimationFrame(step);
  };
  const isPerched = (one) => one.f[0] !== "f" && !one.hop;
  // What they sit on may give way. It hears of every landing and take-off.
  const ground = { depthAt: () => 0, hit() {}, wake() {} };

  /** Ravens lose a feather when they leave in a hurry. */
  function shed({ x, lift }) {
    const feather = node("svg", { viewBox: "0 0 6 10", width: 12, height: 20, class: "feather", "shape-rendering": "crispEdges", "aria-hidden": "true" }, node("path", { d: FEATHER }));
    feather.style.left = `${Math.round(x)}px`;
    perch.append(feather);
    const drift = [[0, -30 - lift, 20, 0], [14, -24, -30, 0.9], [-10, -14, 40, 0.9], [8, -6, 70, 0.6], [2, 0, 90, 0]];
    feather.animate(drift.map(([a, b, turn, opacity]) => ({ transform: `translate(${a}px, ${b}px) rotate(${turn}deg)`, opacity })), { duration: 1900, easing: "ease-in-out" }).finished.finally(() => feather.remove());
  }

  function step(now) {
    frame = 0;
    // A frame's time can lie a little before the moment that asked for it.
    const dt = Math.max(0, Math.min(48, now - last)) / 1000;
    last = now;
    let busy = hunting;
    birds.forEach((one, i) => {
      const d = one.tx - one.x;
      const far = Math.abs(d);
      const led = hunting && i === 0;
      if (motion.matches) {
        if (d || one.f[0] === "f" || one.hop) {
          Object.assign(one, { x: one.tx, hop: undefined });
          settle(one);
        }
        one.lift = one.below = one.sink = 0;
        return;
      }
      // A short way is hopped, as ravens do.
      if (one.hop) {
        one.hop.t = Math.min(1, one.hop.t + dt / 0.19);
        const { t, from, to } = one.hop;
        one.x = from + (to - from) * t;
        one.lift = Math.sin(t * Math.PI) * 11;
        one.sink = t > 0.12 && t < 0.88 ? 0 : 1;
        busy = true;
        if (t < 1) return;
        Object.assign(one, { hop: undefined, lift: 0, sink: 0 });
        ground.hit(one.x, 110);
        if (Math.abs(one.tx - one.x) <= 2) settle(one);
        return;
      }
      one.below = Math.abs(one.below) > 1 ? one.below * Math.max(0, 1 - dt * 5) : 0;
      if (far > 2 && far < 76 && !led && !one.below && one.f[0] !== "f") {
        one.face = d < 0 ? -1 : 1;
        if (one.f === "down") one.f = "level";
        ground.hit(one.x, 60);
        one.hop = { t: 0, from: one.x, to: far < 40 ? one.tx : one.x + d / 2 };
        busy = true;
        return;
      }
      if (far > 2 || led || one.below) {
        if (one.f[0] !== "f") {
          one.wing = 0;
          ground.hit(one.x, -170);
          if (far > 260 && !led) shed(one);
        }
        one.sink = 0;
        one.x += Math.sign(d) * Math.min(far, Math.max(46, Math.min(far * 6.2, one.high === undefined ? 1900 : 620)) * dt);
        if (far > 2) one.face = d < 0 ? -1 : 1;
        // Up in an arc and down again, higher the further it is.
        const up = one.high ?? (led ? 9 + Math.sin(now / 300) * 3 : Math.min(30, 4 + far * 0.075));
        one.lift += (up - one.lift) * Math.min(1, dt * 7);
        // Quick beats to get away and to land, long ones in between, with the wings held out.
        const gliding = far > 150 && far < 520 && !led && one.high === undefined;
        one.wing += dt * (led ? 13 : far < 110 ? 17 : gliding ? 5 : 15);
        one.f = wingbeat(one.wing + i * 2);
        if (gliding && one.f === "f3") one.f = "f2";
        busy = true;
      } else {
        one.x = one.tx;
        if (one.lift > 0.6) {
          // Wings wide open to brake, then the knees give a little.
          one.lift *= Math.max(0, 1 - dt * 11);
          one.f = one.lift > 5 ? "f0" : "f1";
          busy = true;
        } else if (one.f[0] === "f") {
          one.lift = 0;
          settle(one);
          ground.hit(one.x, 340);
          one.sink = 2;
          setTimeout(() => { if (isPerched(one)) { one.sink = 0; draw(); } }, 130);
        }
      }
    });
    draw();
    if (busy) frame = requestAnimationFrame(step);
  }

  function draw(told = true) {
    if (told) ground.wake();
    for (const one of birds) {
      if (one.x === null) continue;
      // Close to the surface they go down and up with it.
      const ride = ground.depthAt(one.x) * Math.max(0, 1 - Math.abs(one.lift - one.below) / 24);
      const up = Math.round((one.lift - one.below - ride) * 2) / 2;
      one.el.style.transform = `translate(${Math.round(one.x - 43)}px, ${-up}px) scaleX(${one.face})`;
      // Its image in the glass goes down as far as the bird goes up.
      one.el.style.setProperty("--gap", `${Math.max(0, up * 2) - 3}px`);
      const open = one.eye && !sleeping;
      const pose = `${one.f} ${open} ${one.sink} ${one.high !== undefined}`;
      if (one.drawn === pose) continue;
      one.drawn = pose;
      FRAMES[one.f].forEach((path, i) => one.parts[i].setAttribute("d", i === EYE && !open ? "" : path));
      one.body.setAttribute("transform", `translate(0 ${one.sink})`);
      one.letter.style.display = one.name === "huginn" && one.high !== undefined && one.f[0] === "f" ? "" : "none";
    }
    const [huginn, muninn] = birds;
    const left = huginn.tx > width * 0.55;
    // With more to say, the words still leave room for Muninn.
    const guide = caption.classList.contains("guide");
    const end = guide && muninn.tx > huginn.tx ? muninn.tx - 50 : width - 50;
    caption.style.transform = `translateX(${Math.round(left ? huginn.tx - 58 : huginn.tx + 58)}px)${left ? " translateX(-100%)" : ""}`;
    caption.style.maxWidth = `${Math.min(guide ? 720 : 470, Math.max(200, (left ? huginn.tx : end - huginn.tx) - 58))}px`;
    caption.style.textAlign = left ? "right" : "left";
    caption.style.opacity = huginn.high || Math.abs(huginn.below) > 20 || Math.abs(huginn.tx - huginn.x) > 90 ? 0 : 1;
  }

  // ---------- habits, when nobody needs them ----------
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const set = (one, change) => { if (isPerched(one)) { Object.assign(one, change); draw(); } };
  const HABITS = [
    async (one) => { set(one, { f: "up" }); await wait(900); set(one, { f: "level" }); }, // the sky
    async (one) => { set(one, { face: -one.face, f: "level" }); await wait(1300); set(one, { face: -one.face }); }, // behind it
    async (one) => { for (let i = 0; i < 3; i++) { set(one, { f: "down", sink: 2 }); await wait(110); set(one, { sink: 0 }); await wait(170); } }, // a crumb
    async (one) => { for (let i = 0; i < 4; i++) { set(one, { sink: i % 2 ? 0 : 1 }); await wait(85); } set(one, { sink: 0 }); }, // ruffled feathers
  ];
  const isIdle = () => !motion.matches && !hunting && !document.hidden;
  const live = async (one) => {
    for (let turn = 0; ; turn++) {
      await wait(1500 + Math.random() * 1700);
      if (!isIdle() || !isPerched(one)) continue;
      // A breath: slower and deeper in sleep.
      set(one, { sink: 1 });
      await wait(sleeping ? 1500 : 620);
      set(one, { sink: 0 });
      if (sleeping || !isIdle()) continue;
      set(one, { eye: false });
      await wait(110);
      one.eye = true;
      draw();
      if (api.free && turn % 2 === 1 && performance.now() - lookedAt > 2500) await HABITS[Math.floor(Math.random() * HABITS.length)](one);
    }
  };
  motion.addEventListener("change", kick);

  // Perched ravens watch the pointer.
  document.addEventListener("pointermove", (event) => {
    if (motion.matches || hunting || sleeping || !api.free || event.pointerType === "touch") return;
    lookedAt = performance.now();
    const box = perch.getBoundingClientRect();
    const [x, y] = [event.clientX - box.left, event.clientY - box.top];
    let moved = false;
    for (const one of birds) {
      if (!isPerched(one) || one.x === null) continue;
      const pose = y < -70 ? "up" : y > 74 ? "down" : "level";
      const face = Math.abs(x - one.x) < 24 ? one.face : x > one.x ? 1 : -1;
      if (pose === one.f && face === one.face) continue;
      Object.assign(one, { f: pose, face });
      moved = true;
    }
    if (moved) draw();
  });

  const api = {
    perch,
    /** Something that gives way under them: { depthAt, hit, wake }. */
    standOn(what) { Object.assign(ground, what); },
    /** How they are right now, for their image in the glass. */
    look: () => birds.map((one) => ({ x: one.x ?? 0, up: one.lift - one.below, face: one.face, f: one.f, open: one.eye && !sleeping, sink: one.sink, colour: one.colour, there: one.x !== null, sits: one.x !== null && isPerched(one) && !one.below, moves: !isPerched(one) || Math.abs(one.below) > 1 })),
    /** Only their places again, because the surface moved. */
    sway: () => draw(false),
    /** Whether they may look around. While a person reads the marks they don't. */
    free: true,
    /** Nothing to do until later: they sleep. */
    sleep(on) {
      if (sleeping === on) return;
      sleeping = on;
      for (const one of birds) if (isPerched(one) && one.x !== null) settle(one);
      draw();
    },
    /** Sends both to their places. In a new width they stand there at once, without flying. */
    aim(huginn, muninn, newWidth = width) {
      if (newWidth !== width) {
        width = newWidth;
        for (const one of birds) Object.assign(one, { x: null, hop: undefined });
      }
      hunting = false;
      if (birds[0].high === undefined) birds[0].tx = huginn;
      birds[1].tx = muninn;
      for (const one of birds) {
        if (one.x !== null) continue;
        one.x = one.tx;
        settle(one);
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
      birds.forEach((one, i) => { if (spots[i] && one.x !== null) Object.assign(one, { x: spots[i][0] - left, below: spots[i][1] - top, hop: undefined }); });
      draw();
      kick();
    },
    /** Huginn stays in the air over the newest input. */
    hunt(x) {
      birds[0].tx = x;
      hunting = true;
      kick();
    },
    /** Huginn takes the letter, carries it off, then comes back. */
    carry() {
      if (motion.matches) return;
      const [huginn] = birds;
      const home = huginn.tx;
      clearTimeout(away);
      Object.assign(huginn, { tx: width + 190, high: 46, hop: undefined });
      kick();
      away = setTimeout(() => {
        Object.assign(huginn, { tx: home, high: undefined });
        kick();
      }, 2600);
    },
  };
  birds.forEach(live);
  return api;
}
