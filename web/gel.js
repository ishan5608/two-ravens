// How glass moves when it's touched. Everything here hangs on springs: it swells, leans, stretches with its speed, overshoots a
// little and comes to rest.
import { bendingFilter, canBend } from "./glass.js";

const still = matchMedia("(prefers-reduced-motion: reduce)");

/** Numbers on springs. Set `goal`, and `show` hears of every step until all of them rest. */
export function springs(start, show, { stiff = 340, damp = 19 } = {}) {
  const [now, speed, goal] = [{ ...start }, {}, { ...start }];
  for (const name of Object.keys(start)) speed[name] = 0;
  let frame = 0;
  let last = 0;
  const step = (time) => {
    frame = 0;
    let left = Math.max(0, Math.min(0.05, (time - last) / 1000));
    last = time;
    for (; left > 0; left -= 1 / 240) {
      const dt = Math.min(left, 1 / 240);
      for (const name of Object.keys(now)) {
        speed[name] += dt * (stiff * (goal[name] - now[name]) - damp * speed[name]);
        now[name] += dt * speed[name];
      }
    }
    const busy = Object.keys(now).some((name) => Math.abs(goal[name] - now[name]) > 0.0008 * Math.max(1, Math.abs(goal[name])) || Math.abs(speed[name]) > 0.02);
    if (!busy) for (const name of Object.keys(now)) [now[name], speed[name]] = [goal[name], 0];
    show(now, speed, busy);
    if (busy) frame = requestAnimationFrame(step);
  };
  const go = () => {
    if (still.matches) {
      for (const name of Object.keys(now)) [now[name], speed[name]] = [goal[name], 0];
      return show(now, speed, false);
    }
    if (frame) return;
    last = performance.now();
    frame = requestAnimationFrame(step);
  };
  return {
    now, speed, goal,
    to(change) { Object.assign(goal, change); go(); },
    jump(change) { Object.assign(goal, change); Object.assign(now, change); for (const name of Object.keys(change)) speed[name] = 0; show(now, speed, false); },
    push(change) { for (const [name, by] of Object.entries(change)) speed[name] += by; go(); },
  };
}

/** A floating piece of glass swells under the finger, leans after it, and swings back. */
export function gel(element, { lean = 6, swell = 0.022, when = () => true } = {}) {
  let from;
  const body = springs({ x: 0, y: 0, size: 0 }, ({ x, y, size }, _, busy) => {
    // Pulled one way it gets longer that way and thinner the other.
    const [long, high] = [Math.abs(x) * 0.0022, Math.abs(y) * 0.005];
    element.style.transform = busy || size || x || y ? `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) scale(${(1 + size + long - high * 0.4).toFixed(4)}, ${(1 + size + high - long).toFixed(4)})` : "";
  }, { stiff: 380, damp: 17 });
  element.addEventListener("pointerdown", (event) => {
    if (!when() || event.pointerType === "touch") return;
    from = [event.clientX, event.clientY];
    element.classList.add("lit");
    body.to({ size: swell });
  });
  addEventListener("pointermove", ({ clientX, clientY }) => {
    if (!from) return;
    const pull = (by) => lean * Math.tanh(by / 70);
    body.to({ x: pull(clientX - from[0]), y: pull(clientY - from[1]) * 0.7 });
  }, { passive: true });
  const free = () => {
    if (!from) return;
    from = undefined;
    element.classList.remove("lit");
    body.to({ x: 0, y: 0, size: 0 });
  };
  addEventListener("pointerup", free);
  addEventListener("pointercancel", free);
  return body;
}

/**
 * The light part behind the chosen tab is a drop. At rest it lies under the words. On its way it rises, turns to clear glass
 * that enlarges what it passes, and stretches with its speed. It can be dragged too.
 */
export function createDrop() {
  const drop = Object.assign(document.createElement("i"), { className: "drop" });
  drop.setAttribute("aria-hidden", "true");
  let track;
  let tabs = [];
  let size = "";
  let held;
  const body = springs({ x: 0, wide: 0, wet: 0 }, ({ x, wide, wet }, speed) => {
    const long = Math.min(0.34, Math.abs(speed.x) / 3200);
    const up = Math.max(0, Math.min(1, wet));
    drop.style.width = `${wide}px`;
    drop.style.transform = `translateX(${x.toFixed(2)}px) scale(${(1 + long + up * 0.07).toFixed(4)}, ${(1 - long * 0.5 + up * 0.16).toFixed(4)})`;
    drop.style.setProperty("--wet", up.toFixed(3));
    drop.classList.toggle("wet", up > 0.12);
    // It dries as soon as it's nearly there.
    if (!held && body && body.goal.wet && Math.abs(body.goal.x - x) < 3 && Math.abs(speed.x) < 90) body.to({ wet: 0 });
  }, { stiff: 300, damp: 25 });
  const placeOf = (tab) => ({ x: tab.offsetLeft + 3, wide: tab.offsetWidth - 6 });
  function shapeFor(tab) {
    const [width, height] = [tab.offsetWidth - 6, tab.offsetHeight - 6];
    if (!canBend || width <= 0 || size === `${width} ${height}`) return;
    size = `${width} ${height}`;
    bendingFilter("drop-bend", { width, height, radius: height / 2, edge: 12, thick: 14, gap: 4, zoom: 1.1 });
  }
  addEventListener("pointermove", ({ clientX }) => {
    if (!held) return;
    const by = clientX - held.x;
    if (!held.moved && Math.abs(by) < 5) return;
    held.moved = true;
    const last = tabs.at(-1).offsetLeft + 3;
    const to = held.from + by;
    // Beyond the ends it only gives way a little.
    body.to({ x: to < 3 ? 3 - 12 * Math.tanh((3 - to) / 60) : to > last ? last + 12 * Math.tanh((to - last) / 60) : to, wet: 1 });
  }, { passive: true });
  const release = () => {
    const { moved } = held ?? {};
    held = undefined;
    if (!moved || !track.isConnected) return;
    const nearest = tabs.reduce((best, tab) => (Math.abs(tab.offsetLeft - body.now.x) < Math.abs(best.offsetLeft - body.now.x) ? tab : best));
    body.to({ ...placeOf(nearest), wet: 1 });
    nearest.click();
  };
  addEventListener("pointerup", release);
  addEventListener("pointercancel", release);
  return {
    /** Sits behind the tab with this number. */
    on(newTrack, at) {
      const fresh = track !== newTrack;
      if (fresh) {
        track = newTrack;
        tabs = [...track.querySelectorAll(".tab")];
        held = undefined;
        track.prepend(drop);
        track.addEventListener("pointerdown", ({ clientX }) => { held = { x: clientX, from: body.now.x, moved: false }; });
      }
      const tab = tabs[at];
      if (!tab?.offsetWidth) return;
      shapeFor(tab);
      const place = placeOf(tab);
      if (fresh) body.jump({ ...place, wet: 0 });
      else if (Math.abs(body.goal.x - place.x) > 1 || body.goal.wide !== place.wide) body.to({ ...place, wet: Math.abs(place.x - body.now.x) > 4 ? 1 : 0 });
    },
  };
}

const BOUNCE = "linear(0,.004,.017,.037,.066,.143,.241,.349,.46,.565,.662,.747,.82,.88,.928,.965,.992,1.011,1.024,1.031,1.034,1.034,1.032,1.028,1.024,1.019,1.014,1.01,1.007,1.004,1.002,1,1)";
/** A panel grows out of the button that opens it, like a drop that lets go. */
export function growFrom(panel, button) {
  const inner = [...panel.children];
  panel.addEventListener("toggle", ({ newState }) => {
    if (newState !== "open" || still.matches || !button.offsetWidth) return;
    const [from, to] = [button.getBoundingClientRect(), panel.getBoundingClientRect()];
    // Its scale in the opening transition is not its size.
    const [width, height] = [panel.offsetWidth, panel.offsetHeight];
    const style = getComputedStyle(panel);
    const [top, right] = [parseFloat(style.top), parseFloat(style.right)];
    if (!to.width) return;
    panel.classList.add("grows");
    for (const one of inner) one.style.width = `${width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)}px`;
    const grow = panel.animate([
      { top: `${from.top}px`, right: `${document.documentElement.clientWidth - from.right}px`, width: `${from.width}px`, height: `${from.height}px`, borderRadius: `${from.height / 2}px` },
      { top: `${top}px`, right: `${right}px`, width: `${width}px`, height: `${height}px`, borderRadius: style.borderTopLeftRadius },
    ], { duration: 520, easing: BOUNCE });
    for (const one of inner) one.animate([{ opacity: 0, filter: "blur(8px)" }, { opacity: 0, filter: "blur(8px)", offset: 0.12 }, { opacity: 1, filter: "blur(0)" }], { duration: 340, easing: "ease-out" });
    grow.finished.catch(() => {}).finally(() => {
      panel.classList.remove("grows");
      for (const one of inner) one.style.width = "";
    });
  });
}
