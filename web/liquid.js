// The ledge that the ravens sit on: liquid glass, computed instead of painted. Its surface is a small simulation that gives
// way under a weight and carries waves. The graphics card follows the light through it: bent by Snell's law where the edge
// curves, each colour a little differently, and mirrored where it's seen at a flat angle. Without WebGL the glass of the
// style sheet stays.
import { FRAMES } from "./frames.js";
import { COLOURS } from "./ravens.js";
import { paintLand } from "./ridges.js";

const STEP = 1 / 240; // seconds
const PACE = 620; // px that a wave runs in a second
/** The points of a surface of this width. Closer together, a wave would jump over them in one step, and the sum explodes. */
export const nodesFor = (width) => Math.max(16, Math.min(256, Math.round(width / Math.max(6.5, PACE * STEP * 2))));
/** One step of the surface: every point is pulled by its neighbours and back to its rest, and loses speed. */
export function advance(push, speed, rest, wide, step = STEP) {
  const pull = (PACE / wide) ** 2;
  const last = push.length - 1;
  for (let i = 1; i < last; i++) speed[i] += step * (pull * (push[i - 1] + push[i + 1] - 2 * push[i]) - 210 * (push[i] - rest[i]) - 6.5 * speed[i]);
  for (let i = 1; i < last; i++) push[i] += step * speed[i];
}
const RINGS = 4;

const VERTEX = `#version 300 es
in vec2 place;
void main() { gl_Position = vec4(place, 0., 1.); }`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
out vec4 colour;
uniform vec2 uSize; uniform float uDense;   // the canvas in px, and device pixels in one of them
uniform vec4 uBox; uniform float uRadius, uPower, uBevel, uThick, uGap; // the glass: place and size, corner and how square it is, width of the curved edge, height, distance to what lies behind
uniform float uHollow;                      // 1: only the edge, around a card
uniform sampler2D uLand; uniform vec4 uView; // the land, and where the canvas lies on the screen
uniform sampler2D uWave; uniform int uNodes; // how far the surface is pushed down at its points, in px
uniform sampler2D uBirds; uniform vec4 uBird[2]; // the drawings, and for each: x, height, face, whether it's there
uniform float uMirror, uDeep;
uniform vec3 uMoon, uMoonIn, uMoonOut; uniform vec4 uHalo;
uniform vec4 uTint; uniform vec3 uSky, uGround; uniform float uShine;
uniform vec2 uLight; uniform float uEdge;   // the lamp, and how dark the edge is beside the bright line
uniform vec4 uRing[${RINGS}];               // x, y, age, strength
uniform vec4 uShadow;

// Written with care for graphics cards: pow() of a number below 0 is no number there, and smoothstep() may only go upwards.
float bell(float x) { return exp(-x * x); }
float push(float x) {
  float at = clamp((x - uBox.x) / uBox.z, 0., 1.) * float(uNodes - 1);
  int i = int(floor(at));
  float a = texelFetch(uWave, ivec2(i, 0), 0).r, b = texelFetch(uWave, ivec2(min(i + 1, uNodes - 1), 0), 0).r;
  float ends = smoothstep(0., uRadius, x - uBox.x) * smoothstep(0., uRadius, uBox.x + uBox.z - x);
  return mix(a, b, fract(at)) * ends;
}
/** Distance to the edge of a box around 0, below 0 inside. Its corners are round at a power of 2, and squarer above. */
float box(vec2 p) {
  vec2 q = abs(p) - uBox.zw * .5 + uRadius, r = max(q, 0.);
  float far = uPower > 2.01 ? pow(pow(r.x, uPower) + pow(r.y, uPower), 1. / uPower) : length(r);
  return far + min(max(q.x, q.y), 0.) - uRadius;
}
/** Distance to the edge of the glass. What its surface loses above bulges out a little below. */
float edge(vec2 p) {
  float down = push(p.x);
  float top = uBox.y + down, bottom = uBox.y + uBox.w + down * (uHollow > .5 ? 0. : .35);
  float y = (p.y - top) / max(bottom - top, 1.) * uBox.w;
  return box(vec2(p.x - uBox.x, y) - uBox.zw * .5);
}
vec3 behind(vec2 p, float soft) {
  vec3 land = textureLod(uLand, (uView.xy + p) / uView.zw, soft).rgb;
  if (uMoon.z <= 0.) return land;
  float far = length(p - uMoon.xy);
  land = mix(land, uHalo.rgb, uHalo.a * exp(-max(far - uMoon.z, 0.) / 24.));
  vec2 m = (p - uMoon.xy) / uMoon.z;
  vec3 face = mix(uMoonIn, uMoonOut, smoothstep(0., 1.45, length(m - vec2(-.16, -.32))));
  return mix(land, face, 1. - smoothstep(-1.2 - soft, 1.2 + soft, far - uMoon.z));
}
vec4 bird(int i, vec2 at) {
  if (at.x < 0. || at.x > 92. || at.y < 0. || at.y > 72.) return vec4(0.);
  return textureLod(uBirds, vec2((at.x / 92. + float(i)) * .5, at.y / 72.), 0.);
}
/** Both ravens as the surface shows them: upside down, bent with it, and lost with the depth. */
vec4 mirrored(vec2 p, vec3 n, float squeeze) {
  if (min(abs(p.x - uBird[0].x) + 500. * step(uBird[0].w, .5), abs(p.x - uBird[1].x) + 500. * step(uBird[1].w, .5)) > 72.) return vec4(0.);
  float top = uBox.y + push(p.x);
  float down = p.y - top;
  if (down < -1.) return vec4(0.);
  float lean = (push(p.x + 3.) - push(p.x - 3.)) / 6.;
  float above = max(down, 0.) * squeeze;
  vec4 sum = vec4(0.);
  for (int i = 0; i < 2; i++) {
    vec4 b = uBird[i];
    if (b.w < .5) continue;
    vec2 at = vec2(43. + (p.x - b.x + n.x * 20. + lean * above * 1.6) * b.z, 70. - above + b.y);
    float blur = .35 + above * .035;
    vec4 one = (bird(i, at) * 2. + bird(i, at + vec2(blur, 0.)) + bird(i, at - vec2(blur, 0.)) + bird(i, at + vec2(0., blur)) + bird(i, at - vec2(0., blur))) / 6.;
    sum += one * (1. - sum.a);
  }
  return sum * exp(-above / uDeep);
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, uSize.y * uDense - gl_FragCoord.y) / uDense;
  // Well inside a card there is only the image of the ravens, so most of the work can be left out.
  if (uHollow > .5 && p.y > uBox.y + uBevel + 13. && box(p - uBox.xy - uBox.zw * .5) < -uBevel - 2.) {
    colour = mirrored(p, vec3(0., 0., 1.), 1.) * uMirror * .62;
    return;
  }
  float d = edge(p);
  float inside = -d;
  float cover = clamp(.5 - d * uDense, 0., 1.);

  // Outside: a soft shadow, and the light that the glass gathers below itself.
  vec4 outer = vec4(0.);
  if (cover < 1. && uHollow < .5) {
    float under = edge(p - vec2(0., 12.));
    float dark = uShadow.a * max(exp(-max(under, 0.) / 14.) - .06, 0.) * smoothstep(-4., 22., p.y - uBox.y);
    outer = vec4(uShadow.rgb * dark, dark);
    float lamp = bell((p.x - uMoon.x) / 150.);
    float gathered = bell((p.y - uBox.y - uBox.w - 10.) / 7.) * smoothstep(uRadius, uRadius * 2.6, min(p.x - uBox.x, uBox.x + uBox.z - p.x));
    outer.rgb += uSky * gathered * (.02 + .15 * lamp) * uShine;
  }
  if (cover <= 0.) { colour = outer; return; }

  float t = clamp(inside / uBevel, 0., 1.);
  float paper = uHollow > .5 ? smoothstep(uBevel - .8, uBevel + .8, inside) : 0.;

  // The edge is a quarter of a squircle, so it starts steep and ends flat.
  float u = 1. - t, u4 = u * u * u * u;
  float high = uThick * pow(max(1. - u4, 0.), .25);
  float slope = min(uThick / uBevel * u * u * u / pow(max(1. - u4, .002), .75), 5.);
  vec2 out_ = vec2(edge(p + vec2(.7, 0.)) - edge(p - vec2(.7, 0.)), edge(p + vec2(0., .7)) - edge(p - vec2(0., .7))) / 1.4;
  vec2 tilt = out_ * slope;
  for (int i = 0; i < ${RINGS}; i++) {
    vec4 r = uRing[i];
    if (r.w <= 0.) continue;
    vec2 to = p - r.xy;
    float far = length(to) + .001, front = far - r.z * 420.;
    tilt += to / far * r.w * exp(-r.z * 3.2 - front * front / 1500.) * sin(front * .16);
  }
  vec3 n = normalize(vec3(tilt, 1.));

  if (paper >= 1.) {
    // On the card itself only the image of the ravens is left.
    vec4 image = mirrored(p, vec3(0., 0., 1.), 1.) * uMirror * .62;
    colour = image;
    return;
  }

  vec3 way = vec3(0., 0., -1.);
  float soft = .4 + 1.5 * t;
  vec3 seen;
  for (int i = 0; i < 3; i++) {
    vec3 r = refract(way, n, 1. / (1.47 + .035 * float(i)));
    seen[i] = behind(p + r.xy / max(-r.z, .25) * (high + uGap), soft)[i];
  }
  seen = mix(seen, uTint.rgb, uTint.a * mix(.3, 1., t));

  // What it mirrors: the ravens, the sky above and the ground below, more at flat angles.
  vec4 image = mirrored(p, n, mix(2.1, 1., smoothstep(0., .8, t))) * uMirror;
  seen = seen * (1. - image.a) + image.rgb;
  float low = max(1. - n.z, 0.), flat_ = .02 + .98 * low * low * low;
  seen = mix(seen, mix(uGround, uSky, .5 - .5 * n.y / max(length(n.xy), .001) * smoothstep(0., .25, length(n.xy))), flat_ * uShine);

  // The lamp on the surface, and the thin bright line around it: brightest where the edge faces the light, and where it leaves.
  vec3 to = normalize(vec3(uLight - p, 80.));
  float gloss = max(dot(n, normalize(to + vec3(0., 0., 1.))), 0.);
  seen += uSky * (pow(gloss, 90.) * .5 + pow(gloss, 14.) * .06) * uShine;
  vec2 away = p - uLight;
  float facing = pow(abs(dot(normalize(out_ + 1e-4), normalize(away + 1e-4))), 1.5);
  float close = exp(-away.x * away.x / 90000.);
  float line = 1. - smoothstep(.35, 1.9, inside);
  seen = mix(seen, uSky, line * (.2 + .75 * facing * close) * uShine);
  seen *= 1. - uEdge * smoothstep(0., 5., inside) * (1. - smoothstep(5., 13., inside));

  float whole = cover * (1. - paper);
  vec4 onPaper = paper > 0. ? mirrored(p, vec3(0., 0., 1.), 1.) * uMirror * .62 * paper : vec4(0.);
  colour = vec4(clamp(seen, 0., 1.) * whole, whole) + onPaper * cover;
  colour += outer * (1. - colour.a);
}`;

/** Any colour of the style sheet as four numbers from 0 to 1. */
const reader = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
function numbers(text) {
  reader.clearRect(0, 0, 1, 1);
  reader.fillStyle = "#000";
  reader.fillStyle = text;
  const found = /^#(..)(..)(..)$/.exec(reader.fillStyle);
  if (found) return [...found.slice(1).map((one) => parseInt(one, 16) / 255), 1];
  const [r, g, b, a = 1] = reader.fillStyle.match(/[\d.]+/g).map(Number);
  return [r / 255, g / 255, b / 255, a];
}

/** @param {{ ravens: object }} their places come from here, and they ride on the surface */
export function createLiquid({ ravens }) {
  if (["(prefers-reduced-transparency: reduce)", "(prefers-contrast: more)"].some((query) => matchMedia(query).matches)) return undefined;
  let known = 2;
  try { known = Number(sessionStorage.getItem("two-ravens-glass") ?? 2); } catch {}
  if (known === 0) return undefined;
  const canvas = Object.assign(document.createElement("canvas"), { className: "liquid" });
  canvas.setAttribute("aria-hidden", "true");
  const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false });
  if (!gl) return undefined;
  // Without a graphics card the processor has to compute every pixel, and may be too slow for it.
  const named = gl.getExtension("WEBGL_debug_renderer_info");
  const byProcessor = /swiftshader|llvmpipe|software|basic render/i.test(String(gl.getParameter(named ? named.UNMASKED_RENDERER_WEBGL : gl.RENDERER)));
  const program = gl.createProgram();
  for (const [type, text] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, text);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.warn("The liquid glass can't be drawn here:", gl.getShaderInfoLog(shader));
      return undefined;
    }
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return undefined;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const place_ = gl.getAttribLocation(program, "place");
  gl.enableVertexAttribArray(place_);
  gl.vertexAttribPointer(place_, 2, gl.FLOAT, false, 0, 0);
  const names = new Map();
  const at = (name) => { if (!names.has(name)) names.set(name, gl.getUniformLocation(program, name)); return names.get(name); };
  const set = (name, ...values) => gl[`uniform${values.length}f`](at(name), ...values);
  const texture = (unit, name, filter) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    const one = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, one);
    for (const [key, value] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MAG_FILTER, filter], [gl.TEXTURE_MIN_FILTER, unit === 0 ? gl.LINEAR_MIPMAP_LINEAR : filter]]) gl.texParameteri(gl.TEXTURE_2D, key, value);
    gl.uniform1i(at(name), unit);
    return one;
  };
  texture(0, "uLand", gl.LINEAR);
  texture(1, "uWave", gl.NEAREST);
  texture(2, "uBirds", gl.LINEAR);

  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const land = document.createElement("canvas");
  const sprites = Object.assign(document.createElement("canvas"), { width: 2 * 46 * 4, height: 36 * 4 });
  let [push, speed, rest] = [[], [], []];
  let ledge;
  let shape;
  let colours;
  let drawnBirds = "";
  let landAt = "";
  let rings = [];
  let frame = 0;
  let last = 0;
  let owed = 0;
  let [moonAt, moonWas] = [0, 0];
  let finest = known; // pixels computed for one of the page
  let late = 0;
  let broken = false;
  let rested = false; // whether the last frame was left out
  let shift = 0; // from the corner of the glass to where the ravens' places are counted from
  const lamp = { x: 0, y: -120, tx: 0, ty: -120 };

  /** The colours of the theme that is on. */
  function readColours() {
    const style = getComputedStyle(document.documentElement);
    colours = Object.fromEntries(["moon-1", "moon-2", "halo", "clear", "rim-1", "fog", "ridge-3", "card", "red", "gold", "rk-hi", "rw-hi", ...COLOURS].map((name) => [name, numbers(style.getPropertyValue(`--${name}`))]));
    colours.dark = document.documentElement.className === "dark";
    landAt = drawnBirds = "";
  }
  function drawLand() {
    const key = `${innerWidth} ${innerHeight}`;
    if (landAt === key) return;
    landAt = key;
    [land.width, land.height] = [innerWidth, innerHeight];
    paintLand(land.getContext("2d"), innerWidth, innerHeight);
    gl.activeTexture(gl.TEXTURE0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, land);
    gl.generateMipmap(gl.TEXTURE_2D);
  }
  /** Both drawings side by side, as the ravens hold themselves right now. */
  function drawBirds(birds) {
    const key = birds.map(({ f, open, sink }) => `${f} ${open} ${sink}`).join();
    if (key === drawnBirds) return;
    drawnBirds = key;
    const context = sprites.getContext("2d");
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, sprites.width, sprites.height);
    const css = ([r, g, b]) => `rgb(${r * 255} ${g * 255} ${b * 255})`;
    birds.forEach(({ f, open, sink, colour }, i) => {
      FRAMES[f].forEach((path, part) => {
        if (part === 8 && !open) return;
        const name = COLOURS[part] ?? colour;
        context.setTransform(4, 0, 0, 4, i * 46 * 4, part === 7 ? 0 : sink * 4);
        if (name === "rk" || name === "rw") {
          const light = context.createLinearGradient(0, 8, 0, 29);
          light.addColorStop(0, css(colours[`${name}-hi`]));
          light.addColorStop(1, css(colours[name]));
          context.fillStyle = light;
        } else context.fillStyle = css(colours[name]);
        context.fill(new Path2D(path));
      });
    });
    gl.activeTexture(gl.TEXTURE2);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sprites);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  }

  /** The ravens in the places of the glass. On another part of the page they don't touch it. */
  function birdsHere() {
    const here = ledge.contains(ravens.perch);
    return ravens.look().map((one) => ({ ...one, x: one.x + indent(), there: one.there && here, sits: one.sits && here }));
  }
  const indent = () => (ledge.contains(ravens.perch) ? ravens.perch.getBoundingClientRect().left - ledge.getBoundingClientRect().left : 0);

  /** Whoever sits on it presses it down a little. */
  function weigh(birds) {
    rest.fill(0);
    for (const { x, sits } of birds) {
      if (!sits) continue;
      for (let i = 0; i < rest.length; i++) rest[i] += 2.4 * Math.exp(-((placeAt(i) - x) ** 2) / 1800);
    }
  }
  function simulate(seconds) {
    const wide = shape.width / (push.length - 1);
    owed = Math.min(owed + seconds, 0.05);
    for (; owed >= STEP; owed -= STEP) advance(push, speed, rest, wide);
  }
  const placeAt = (i) => (i / (push.length - 1)) * shape.width;
  /** Calm is when nothing has moved for some frames. A wave stands still for a moment too, where it turns. */
  let quiet = 0;
  function isCalm() {
    quiet = rings.length === 0 && speed.every((one) => Math.abs(one) < 0.9) ? quiet + 1 : 0;
    return quiet > 9;
  }

  function draw() {
    const box = canvas.getBoundingClientRect();
    if (!box.width || box.bottom < 0 || box.top > innerHeight) return;
    const dense = Math.min(devicePixelRatio || 1, 2, finest);
    const [w, h] = [Math.round(shape.canvasWidth * dense), Math.round(shape.canvasHeight * dense)];
    if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
    gl.viewport(0, 0, w, h);
    drawLand();
    const birds = birdsHere();
    drawBirds(birds);
    gl.activeTexture(gl.TEXTURE1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, push.length, 1, 0, gl.RED, gl.FLOAT, push);
    gl.uniform1i(at("uNodes"), push.length);
    set("uSize", shape.canvasWidth, shape.canvasHeight);
    set("uDense", dense);
    set("uBox", shape.left, shape.top, shape.width, shape.height);
    set("uRadius", shape.radius);
    set("uPower", shape.power);
    set("uBevel", shape.bevel);
    set("uThick", shape.thick);
    set("uGap", shape.gap);
    set("uHollow", shape.hollow ? 1 : 0);
    set("uView", box.left, box.top, innerWidth, innerHeight);
    birds.forEach(({ x, up, face, there }, i) => set(`uBird[${i}]`, shape.left + x, up, face, there ? 1 : 0));
    set("uMirror", colours.dark ? 0.85 : 0.58);
    set("uDeep", shape.hollow ? 17 : 21);
    set("uEdge", colours.dark ? 0.12 : shape.hollow ? 0 : 0.045);
    const moon = shape.moon?.getBoundingClientRect();
    moonAt = moon?.width ? moon.left : 0;
    if (moon?.width) set("uMoon", moon.left - box.left + moon.width / 2, moon.top - box.top + moon.height / 2, moon.width / 2);
    else set("uMoon", 0, 0, 0);
    set("uMoonIn", ...colours["moon-1"].slice(0, 3));
    set("uMoonOut", ...colours["moon-2"].slice(0, 3));
    set("uHalo", ...colours.halo);
    const tint = colours.clear;
    set("uTint", tint[0], tint[1], tint[2], tint[3] * (shape.hollow ? 0.5 : 1));
    set("uSky", ...(colours.dark ? [1, 0.98, 0.95] : [1, 1, 1]));
    set("uGround", ...colours["ridge-3"].slice(0, 3));
    set("uShine", colours.dark ? 0.62 : 0.95);
    set("uLight", lamp.x, lamp.y);
    for (let i = 0; i < RINGS; i++) set(`uRing[${i}]`, ...(rings[i] ? [rings[i].x, rings[i].y, rings[i].age, rings[i].strength] : [0, 0, 0, 0]));
    set("uShadow", ...(colours.dark ? [0, 0, 0, 0.42] : [0.09, 0.08, 0.11, 0.2]));
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    // Around a card only the edge has something to show, and what hangs down from its upper side.
    const { left, top, width, height, canvasWidth, canvasHeight } = shape;
    const deep = Math.min(height, 86);
    const parts = shape.hollow ? [[0, 0, canvasWidth, top + deep], [0, top + deep, left + 16, height - deep], [left + width - 16, top + deep, left + 16, height - deep], [0, top + height - 34, canvasWidth, canvasHeight]] : [[0, 0, canvasWidth, canvasHeight]];
    gl.enable(gl.SCISSOR_TEST);
    let done = 0; // no pixel twice, for the edge is half transparent
    for (const [x, y, wide, high] of parts) {
      const from = x === 0 && wide === canvasWidth ? Math.max(y, done) : y;
      const till = Math.min(y + high, canvasHeight);
      if (till <= from) continue;
      gl.scissor(Math.floor(x * dense), Math.round(h - till * dense), Math.ceil(wide * dense), Math.round((till - from) * dense));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (wide === canvasWidth) done = till;
    }
    gl.disable(gl.SCISSOR_TEST);
  }

  /**
   * When frames keep coming late, fewer pixels are computed. When that doesn't help, the plain glass takes over, but only
   * where the processor draws: a graphics card is never too slow for this, so then something else is.
   */
  function watch(seconds) {
    late = Math.max(0, late + (seconds > 0.045 ? 4 : seconds > 0.03 ? 1 : -0.5));
    if (late < 24) return;
    late = 0;
    if (finest > 1) finest = 1;
    else if (!byProcessor) return;
    else if (finest > 0.6) finest = 0.6;
    else giveUp();
    if (byProcessor) keep(broken ? 0 : finest);
  }
  /** The next page of this visit starts with what worked here. */
  function keep(level) {
    try { sessionStorage.setItem("two-ravens-glass", String(level)); } catch {}
  }
  function giveUp() {
    ledge?.classList.remove("is-liquid");
    canvas.remove();
    [ledge, shape, broken] = [undefined, undefined, true];
  }

  function run(now) {
    frame = 0;
    if (!shape) return;
    shift = indent();
    const seconds = Math.max(0, Math.min(0.048, (now - last) / 1000));
    last = now;
    watch(seconds);
    if (!shape) return;
    const birds = birdsHere();
    weigh(birds);
    if (motion.matches) {
      push.set(rest);
      speed.fill(0);
      rings = [];
    } else {
      simulate(seconds);
      for (const ring of rings) ring.age += seconds;
      rings = rings.filter(({ age }) => age < 1.6);
    }
    const ease = 1 - Math.exp(-seconds * 9);
    lamp.x += (lamp.tx - lamp.x) * ease;
    lamp.y += (lamp.ty - lamp.y) * ease;
    ravens.sway();
    // When only the light wanders along the edge of a card, every second frame is enough.
    const still = shape.hollow && quiet > 0 && !birds.some(({ moves, there, up }) => moves && there && up < 34);
    rested = still && !rested;
    if (!rested) draw();
    const lampMoves = Math.abs(lamp.tx - lamp.x) + Math.abs(lamp.ty - lamp.y) > 0.6;
    const moonMoves = moonAt !== moonWas;
    moonWas = moonAt;
    if (rested || !isCalm() || lampMoves || moonMoves || birds.some(({ moves }) => moves)) wake();
  }
  function wake() {
    if (frame || !shape) return;
    if (performance.now() - last > 200) last = performance.now();
    frame = requestAnimationFrame(run);
  }

  function measure() {
    if (!ledge?.isConnected || !ledge.offsetWidth) return;
    const { hollow, moon, margin } = shape;
    const [width, height] = [ledge.offsetWidth, ledge.offsetHeight];
    const { borderTopLeftRadius, cornerShape } = getComputedStyle(ledge);
    const radius = Math.min(parseFloat(borderTopLeftRadius) || 0, height / 2);
    const power = 2 ** Number(/superellipse\(([\d.]+)\)/.exec(cornerShape)?.[1] ?? 1);
    shape = { hollow, moon, margin, width, height, left: margin.x, top: margin.top, canvasWidth: width + 2 * margin.x, canvasHeight: height + margin.top + margin.bottom, radius, power, bevel: hollow ? 8 : Math.min(26, height / 2), thick: hollow ? 9 : 30, gap: hollow ? 5 : 16 };
    Object.assign(canvas.style, { left: `${-margin.x}px`, top: `${-margin.top}px`, width: `${shape.canvasWidth}px`, height: `${shape.canvasHeight}px` });
    if (push.length !== nodesFor(width)) [push, speed, rest] = [0, 1, 2].map(() => new Float32Array(nodesFor(width)));
    shift = indent();
    restLamp();
    wake();
  }
  /** Without a pointer the light comes from the moon, or from above. */
  function restLamp() {
    const moon = shape.moon?.getBoundingClientRect();
    const box = canvas.getBoundingClientRect();
    [lamp.tx, lamp.ty] = moon?.width ? [moon.left - box.left + moon.width / 2, moon.top - box.top - 40] : [shape.left + shape.width * 0.22, shape.top - 170];
  }
  const sizes = new ResizeObserver(measure);

  document.addEventListener("pointermove", ({ clientX, clientY, pointerType }) => {
    if (!shape || motion.matches || pointerType === "touch") return;
    const box = canvas.getBoundingClientRect();
    const [x, y] = [clientX - box.left, clientY - box.top];
    const before = [lamp.tx, lamp.ty];
    if (y < -260 || y > shape.canvasHeight + 260) restLamp();
    else [lamp.tx, lamp.ty] = [x, Math.min(y, shape.top + shape.height * 0.5) - 46];
    if (Math.abs(lamp.tx - before[0]) + Math.abs(lamp.ty - before[1]) > 0.5) wake();
  }, { passive: true });
  addEventListener("scroll", wake, { passive: true });
  addEventListener("resize", () => { landAt = ""; wake(); });
  new MutationObserver(() => { readColours(); wake(); }).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  canvas.addEventListener("webglcontextlost", giveUp);
  readColours();

  const node = (x) => Math.max(0, Math.min(push.length - 1, (x / shape.width) * (push.length - 1)));
  return {
    canvas,
    /** Becomes the surface of this element. `hollow`: only a glass edge around it. */
    cover(element, { hollow = false, moon } = {}) {
      if (ledge === element || broken) return;
      if (ledge) {
        sizes.unobserve(ledge);
        ledge.classList.remove("is-liquid");
      }
      ledge = element;
      push = [];
      rings = [];
      if (!ledge) {
        canvas.remove();
        shape = undefined;
        return;
      }
      shape = { hollow, moon, margin: hollow ? { x: 6, top: 14, bottom: 6 } : { x: 46, top: 26, bottom: 60 } };
      ledge.prepend(canvas);
      ledge.classList.add("is-liquid");
      measure();
      [lamp.x, lamp.y] = [lamp.tx, lamp.ty];
      sizes.observe(ledge);
    },
    /** How far the surface is pushed down at a raven's place. */
    depthAt(bird) {
      if (!shape || push.length === 0 || !ledge.contains(ravens.perch)) return 0;
      const i = node(bird + shift);
      return push[Math.floor(i)] * (1 - (i % 1)) + push[Math.min(push.length - 1, Math.floor(i) + 1)] * (i % 1);
    },
    /** Something hits the surface from above, or pulls it up with a strength below 0. */
    hit(bird, strength, wide = 20) {
      if (!shape || motion.matches || !ledge.contains(ravens.perch)) return;
      const x = bird + shift;
      for (let i = 1; i < push.length - 1; i++) speed[i] += strength * Math.exp(-(((placeAt(i) - x) / wide) ** 2));
      wake();
    },
    /** A ring that runs through the glass from here, in px from its corner. */
    ring(x, y, strength = 0.5) {
      if (!shape || shape.hollow || motion.matches) return;
      rings = [{ x: shape.left + x, y: shape.top + y, age: 0, strength }, ...rings].slice(0, RINGS);
      wake();
    },
    wake,
  };
}
