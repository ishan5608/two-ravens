// The page's own scroll bar as a drop of glass that floats over the land, so no grey strip cuts it off. The scrolling itself
// stays the browser's: wheel, keys and touch work as ever. Fingers, and people who asked for more contrast, keep the usual bar.

/** Where the handle lies on its track, in px, for a page this long. Nothing when all of it is in sight. */
export function handleFor({ seen, long, at, track, least = 44 }) {
  if (long <= seen + 1 || track <= least) return undefined;
  const size = Math.max(least, (track * seen) / long);
  return { size, from: (track - size) * Math.max(0, Math.min(1, at / (long - seen))) };
}

export function floatingScroll() {
  if (!matchMedia("(hover: hover) and (pointer: fine)").matches || matchMedia("(prefers-contrast: more), (forced-colors: active)").matches) return;
  const page = document.documentElement;
  const handle = document.createElement("i");
  const bar = Object.assign(document.createElement("div"), { className: "scroller" });
  bar.setAttribute("aria-hidden", "true");
  bar.append(handle);
  document.body.append(bar);
  page.dataset.scroll = "floats"; // not a class: the page's only class is its theme

  let place;
  let held;
  let asked = 0;
  const show = () => {
    asked = 0;
    place = handleFor({ seen: innerHeight, long: page.scrollHeight, at: scrollY, track: bar.clientHeight });
    bar.classList.toggle("on", Boolean(place));
    if (!place) return;
    handle.style.height = `${place.size.toFixed(1)}px`;
    handle.style.transform = `translateY(${place.from.toFixed(1)}px)`;
  };
  const ask = () => { asked ||= requestAnimationFrame(show); };
  const go = (from) => scrollTo({ top: (from / (bar.clientHeight - place.size)) * (page.scrollHeight - innerHeight), behavior: "instant" });

  bar.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !place) return;
    event.preventDefault(); // the focus stays where it is, and no text gets selected
    const y = event.clientY - bar.getBoundingClientRect().top;
    // Beside the handle, the page jumps there and the handle comes to the pointer.
    held = y >= place.from && y <= place.from + place.size ? y - place.from : place.size / 2;
    bar.setPointerCapture(event.pointerId);
    bar.classList.add("held");
    go(y - held);
  });
  bar.addEventListener("pointermove", ({ clientY }) => {
    if (held !== undefined && place) go(clientY - bar.getBoundingClientRect().top - held);
  });
  const free = () => {
    held = undefined;
    bar.classList.remove("held");
  };
  bar.addEventListener("pointerup", free);
  bar.addEventListener("lostpointercapture", free);
  addEventListener("scroll", ask, { passive: true });
  addEventListener("resize", ask);
  new ResizeObserver(ask).observe(document.body);
  show();
}
