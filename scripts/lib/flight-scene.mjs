// Draws flight scenes with WebGL 2: a dark space with a net of lines, drifting particles, and lights that open into
// their symbol, their name, and their steps. Runs inside the isolated Chromium, next to film-compositor.mjs, which sends
// the finished frames on. Every frame is a function of its time alone, and a fast camera is drawn several times into one
// frame, which gives the soft blur of a film camera.

import { ICONS } from './flight-icons.mjs';
import { LIGHT, STATION, VIEW, add, cameraAt, clamp, ease, eyeOf, inWorld, linePieces, meetingLines, mix, onPicture, placeLights, span, zoomOf } from './flight-motion.mjs';

const CAMERA = `
uniform vec3 eye, axisX, axisY, axisZ; uniform vec2 frame; uniform float zoom, reachFar;
vec3 seen(vec3 p) { vec3 d = p - eye; return vec3(dot(d, axisX), dot(d, axisY), dot(d, axisZ)); }
vec2 onFrame(vec3 v) { return frame * 0.5 + vec2(v.x, -v.y) / v.z * zoom; }
float haze(float depth) { return exp(-max(0.0, depth - reachFar) * 0.024) * smoothstep(0.6, 2.4, depth); }`;

const LINE_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec2 corner; layout(location = 1) in vec3 from; layout(location = 2) in vec3 to; layout(location = 3) in vec4 tint;
layout(location = 4) in float wide;${CAMERA}
out vec2 place; flat out vec2 a, b; flat out float half_; flat out vec4 light;
void main() {
  vec3 p = seen(from), q = seen(to);
  float near = 0.5;
  if (p.z < near && q.z < near) { gl_Position = vec4(2.0, 2.0, 0.0, 1.0); return; }
  if (p.z < near) p = mix(q, p, (q.z - near) / (q.z - p.z));
  if (q.z < near) q = mix(p, q, (p.z - near) / (p.z - q.z));
  a = onFrame(p); b = onFrame(q);
  float depth = max(near, 0.5 * (p.z + q.z));
  float full = wide * zoom / depth * 0.5;
  half_ = max(full, 0.75);
  light = tint * haze(depth) * min(1.0, full / 0.75 + 0.18);
  float room = half_ * 5.0 + 2.0;
  vec2 way = b - a; float size = length(way);
  vec2 along = size > 0.0001 ? way / size : vec2(1.0, 0.0);
  vec2 across = vec2(-along.y, along.x);
  place = mix(a, b, corner.x * 0.5 + 0.5) + along * corner.x * room + across * corner.y * room;
  gl_Position = vec4(place / frame * 2.0 - 1.0, 0.0, 1.0);
}`;
const LINE = `#version 300 es
precision highp float; in vec2 place; flat in vec2 a, b; flat in float half_; flat in vec4 light; out vec4 color;
void main() {
  vec2 way = b - a; float t = clamp(dot(place - a, way) / max(dot(way, way), 0.0001), 0.0, 1.0);
  float d = length(place - a - way * t);
  float core = 1.0 - smoothstep(half_ - 0.7, half_ + 0.7, d);
  float soft = exp(-pow(d / (half_ * 2.2 + 0.6), 2.0)) * 0.28;
  color = vec4(light.rgb * max(core, soft), 0.0);
}`;

const GLOW_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec2 corner; layout(location = 1) in vec3 at; layout(location = 2) in vec4 tint; layout(location = 3) in vec2 shape;${CAMERA}
out vec2 place; flat out vec4 light; flat out float kind;
void main() {
  vec3 p = seen(at);
  if (p.z < 0.6) { gl_Position = vec4(2.0, 2.0, 0.0, 1.0); return; }
  float size = shape.x * zoom / p.z; float drawn = clamp(size, 1.3, frame.y);
  place = corner; kind = shape.y;
  light = tint * haze(p.z) * min(1.0, size * size / (drawn * drawn));
  gl_Position = vec4((onFrame(p) + corner * drawn) / frame * 2.0 - 1.0, 0.0, 1.0);
}`;
const GLOW = `#version 300 es
precision highp float; in vec2 place; flat in vec4 light; flat in float kind; out vec4 color;
void main() {
  float d = length(place);
  if (d > 1.0) discard;
  float soft = kind < 0.5 ? exp(-d * d * 5.0) - 0.0067 : kind < 1.5 ? pow(max(0.0, 1.0 - d), 3.0) * 0.6 + 0.9 * exp(-d * d * 90.0)
    : smoothstep(1.0, 0.86, d) * (0.35 + 0.65 * smoothstep(0.6, 0.95, d));
  color = vec4(light.rgb * soft, 0.0);
}`;

/** A flat picture in the world: text in one color, or a window with round corners that melts into light. */
const SHEET_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec2 corner; uniform vec3 middle, sideX, sideY;${CAMERA}
out vec2 place;
void main() {
  vec3 p = seen(middle + sideX * corner.x + sideY * corner.y);
  place = vec2(corner.x, -corner.y) * 0.5 + 0.5;
  vec2 at = onFrame(p) / frame * 2.0 - 1.0;
  gl_Position = vec4(at * p.z, 0.0, p.z);
}`;
const SHEET = `#version 300 es
precision highp float; uniform sampler2D source; uniform vec4 part; uniform vec3 tint, melt; uniform vec2 extent; uniform float alpha, reveal, molten, radius; uniform bool text;
in vec2 place; out vec4 color;
void main() {
  if (text) {
    float ink = texture(source, place).a;
    float edge = 1.0 - smoothstep(reveal - 0.12, reveal, place.x * 0.88);
    float spark = exp(-pow((place.x * 0.88 - reveal + 0.05) * 14.0, 2.0)) * step(0.001, 1.0 - reveal);
    float a = ink * edge * alpha;
    color = vec4((tint + spark * 0.9) * a, a);
    return;
  }
  vec2 p = abs(place - 0.5) * extent - extent * 0.5 + radius;
  float d = length(max(p, 0.0)) + min(max(p.x, p.y), 0.0) - radius;
  float a = (1.0 - smoothstep(-0.5, 1.0, d / max(0.001, fwidth(d)))) * alpha;
  vec3 seen = pow(texture(source, part.xy + place * part.zw).rgb, vec3(2.2));
  // The last pass presses bright light together; this undoes it, so that the window keeps its own colors.
  vec3 flat_ = 1.0 - 0.42 * seen;
  seen = (sqrt(flat_ * flat_ + 0.64 * seen) - flat_) / 0.32;
  float rim = exp(-pow(d / (extent.y * 0.012), 2.0)) * molten;
  color = vec4((mix(seen, melt, molten * molten) + melt * rim * 2.0) * a, a);
}`;

const FULL = `#version 300 es
layout(location = 0) in vec2 corner; out vec2 place; void main() { place = corner * 0.5 + 0.5; gl_Position = vec4(corner, 0.0, 1.0); }`;
const COPY = `#version 300 es
precision highp float; uniform sampler2D source; uniform float share; in vec2 place; out vec4 color; void main() { color = texture(source, place) * share; }`;
const SMALLER = `#version 300 es
precision highp float; uniform sampler2D source; uniform vec2 pixel; uniform float cut; in vec2 place; out vec4 color;
vec3 at(float x, float y) { return texture(source, place + vec2(x, y) * pixel).rgb; }
void main() {
  vec3 c = at(0.0, 0.0) * 0.25 + (at(-1.0, -1.0) + at(1.0, -1.0) + at(-1.0, 1.0) + at(1.0, 1.0)) * 0.125 + (at(-2.0, 0.0) + at(2.0, 0.0) + at(0.0, -2.0) + at(0.0, 2.0)) * 0.0625;
  float top = max(c.r, max(c.g, c.b));
  color = vec4(c * (cut > 0.0 ? smoothstep(cut * 0.4, cut * 1.6, top) : 1.0), 1.0);
}`;
const LARGER = `#version 300 es
precision highp float; uniform sampler2D source; uniform vec2 pixel; uniform float share; in vec2 place; out vec4 color;
vec3 at(float x, float y) { return texture(source, place + vec2(x, y) * pixel).rgb; }
void main() { color = vec4((at(0.0, 0.0) * 4.0 + (at(-1.0, 0.0) + at(1.0, 0.0) + at(0.0, -1.0) + at(0.0, 1.0)) * 2.0 + at(-1.0, -1.0) + at(1.0, -1.0) + at(-1.0, 1.0) + at(1.0, 1.0)) / 16.0 * share, 1.0); }`;

/** The space itself, the light in it, and the way from light to the colors of a screen. */
const FINISH = `#version 300 es
precision highp float; uniform sampler2D scene, bloom; uniform vec3 axisX, axisY, axisZ, space, edge, warm; uniform vec2 frame; uniform float zoom, seconds, strength, awake; in vec2 place; out vec4 color;
float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float grain(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  vec2 at = (place - 0.5) * frame / zoom; at.y = -at.y;
  vec3 way = normalize(axisZ + axisX * at.x + axisY * at.y);
  vec3 q = way * 3.1 + vec3(0.0, 0.0, seconds * 0.02);
  float cloud = noise(q) * 0.55 + noise(q * 2.3 + 5.0) * 0.3 + noise(q * 5.1 + 9.0) * 0.15;
  float away = length((place - 0.5) * vec2(1.0, 0.8));
  vec3 c = mix(space, edge, smoothstep(0.05, 0.72, away)) * (0.55 + 0.95 * cloud * cloud * 1.6);
  c += warm * 0.035 * smoothstep(0.52, 0.86, cloud) * (1.0 - smoothstep(0.1, 0.7, away));
  // What stands in the picture, such as the window, hides the space behind it.
  vec4 drawn = texture(scene, place);
  c *= 1.0 - clamp(drawn.a, 0.0, 1.0);
  vec3 light = drawn.rgb + texture(bloom, place).rgb * strength;
  c = c * exp(-dot(light, vec3(0.12))) + light;
  c = c * (1.0 + c * 0.16) / (1.0 + c * 0.42);
  c *= 1.0 - 0.28 * awake * smoothstep(0.45, 0.95, away * 1.35);
  c = pow(max(c, 0.0), vec3(1.0 / 2.2));
  color = vec4(c + (grain(gl_FragCoord.xy) - 0.5) / 255.0, 1.0);
}`;

const random = (seed) => { let state = seed >>> 0; return () => { state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0; return ((state ^ (state >>> 13)) >>> 0) / 4294967296; }; };
const linear = ([r, g, b]) => [r ** 2.2, g ** 2.2, b ** 2.2];
const scaled = (color, by) => [color[0] * by, color[1] * by, color[2] * by];

/** Points of the net and the lines between neighbours, with clear air where the camera looks at the steps. */
function spaceNet(places, seed) {
  const next = random(seed);
  const open = (point) => places.every((place) => {
    const from = add(point, place.center, -1);
    const [x, y, z] = [place.axes.right, place.axes.up, place.axes.forward].map((axis) => axis[0] * from[0] + axis[1] * from[1] + axis[2] * from[2]);
    return Math.abs(x) > 7 + Math.max(0, -z) * 0.1 || Math.abs(y) > 4.4 || z > 3.2 || z < -14;
  });
  const points = [];
  while (points.length < 620) {
    const point = [(next() - 0.5) * 66, (next() - 0.5) * 40, (next() - 0.62) * 40];
    if (open(point)) points.push(point);
  }
  const lines = [];
  points.forEach((a, index) => {
    const near = points.map((b, other) => ({ b, other, far: span(a, b) })).filter(({ other, far }) => other > index && far < 6.4)
      .sort((one, two) => one.far - two.far).slice(0, 4);
    for (const { b, far } of near) if ([0.25, 0.5, 0.75].every((share) => open(mix(a, b, share)))) lines.push({ a, b, light: 1 - far / 7.4 });
  });
  return { points, lines, dust: Array.from({ length: 2600 }, () => ({ at: [(next() - 0.5) * 70, (next() - 0.5) * 42, (next() - 0.55) * 52],
    way: [next() - 0.5, next() - 0.5, next() - 0.5], phase: next(), size: 0.018 + 0.05 * next() ** 3 })) };
}

/** Prepare a flight: `plan` from film-flight.mjs, `sheet` a texture of the window it starts from. Returns `draw(ms, into)`. */
export function openFlight(gl, { size, plan, window: opening, release }) {
  const { width: W, height: H } = size;
  if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('This browser cannot draw the light of a flight scene.');
  gl.getExtension('OES_texture_float_linear');
  const zoom = zoomOf(size);
  const places = placeLights(plan.lights);
  const pieces = linePieces(plan, places);
  const meeting = plan.meet ? meetingLines(places) : [];
  const net = spaceNet(places, plan.seed ?? 5);
  const colors = Object.fromEntries(Object.entries(plan.colors).map(([name, color]) => [name, linear(color)]));
  const accents = plan.lights.map((light) => linear(light.color));

  const program = (vertex, fragment) => {
    const handle = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      gl.attachShader(handle, shader);
    }
    gl.linkProgram(handle);
    if (!gl.getProgramParameter(handle, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(handle));
    const known = new Map();
    return { handle, at: (name) => { if (!known.has(name)) known.set(name, gl.getUniformLocation(handle, name)); return known.get(name); } };
  };
  const use = { line: program(LINE_VERTEX, LINE), glow: program(GLOW_VERTEX, GLOW), sheet: program(SHEET_VERTEX, SHEET), copy: program(FULL, COPY),
    smaller: program(FULL, SMALLER), larger: program(FULL, LARGER), finish: program(FULL, FINISH) };
  const corners = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, corners);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  /** A drawn thing: one quad for every row of numbers in its buffer. */
  const instances = (...sizes) => {
    const shape = gl.createVertexArray();
    const buffer = gl.createBuffer();
    gl.bindVertexArray(shape);
    gl.bindBuffer(gl.ARRAY_BUFFER, corners);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    const row = sizes.reduce((sum, count) => sum + count, 0);
    sizes.reduce((offset, count, index) => {
      gl.enableVertexAttribArray(index + 1);
      gl.vertexAttribPointer(index + 1, count, gl.FLOAT, false, row * 4, offset * 4);
      gl.vertexAttribDivisor(index + 1, 1);
      return offset + count;
    }, 0);
    gl.bindVertexArray(null);
    return { shape, buffer, row, data: new Float32Array(row * 4096), count: 0 };
  };
  const push = (into, ...numbers) => {
    if ((into.count + 1) * into.row > into.data.length) { const wider = new Float32Array(into.data.length * 2); wider.set(into.data); into.data = wider; }
    into.data.set(numbers, into.count * into.row);
    into.count += 1;
  };
  const lines = instances(3, 3, 4, 1);
  const glows = instances(3, 4, 2);

  const target = (width, height) => {
    const handle = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, handle);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, width, height);
    for (const name of [gl.TEXTURE_MAG_FILTER, gl.TEXTURE_MIN_FILTER]) gl.texParameteri(gl.TEXTURE_2D, name, gl.LINEAR);
    for (const name of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, name, gl.CLAMP_TO_EDGE);
    const frame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, handle, 0);
    return { handle, frame, width, height };
  };
  const [moment, whole] = [target(W, H), target(W, H)];
  const halves = Array.from({ length: 7 }, (_, index) => target(Math.max(2, W >> (index + 1)), Math.max(2, H >> (index + 1))));
  const full = gl.createVertexArray();
  gl.bindVertexArray(full);
  gl.bindBuffer(gl.ARRAY_BUFFER, corners);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);
  const bind = (unit, item, place) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, item.handle); gl.uniform1i(place, unit); };
  const cover = (tool, into, set) => {
    gl.useProgram(tool.handle);
    gl.bindFramebuffer(gl.FRAMEBUFFER, into.frame);
    gl.viewport(0, 0, into.width, into.height);
    set(tool);
    gl.bindVertexArray(full);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };

  /** Text as a texture of its opacity, `tall` world units for the height of its type, in one or two centered lines. */
  const lettering = (text, tall, { spacing: wanted = 0, centered = false, most = Infinity } = {}) => {
    // Letters of these scripts are joined; space between them would take a word apart.
    const spacing = /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Mongolian}\p{Script=Devanagari}\p{Script=Bengali}]/u.test(text) ? 0 : wanted;
    const pixels = Math.min(320, Math.ceil((tall * zoom * 2.1) / VIEW.distance));
    const measure = new OffscreenCanvas(4, 4).getContext('2d');
    const font = `${plan.weight ?? 400} ${pixels}px ${plan.font}`;
    const rows = text.split('\n');
    const prepare = (context) => { context.font = font; context.letterSpacing = `${(pixels * spacing).toFixed(1)}px`; context.textBaseline = 'alphabetic'; context.fillStyle = '#fff'; };
    prepare(measure);
    const widths = rows.map((row) => measure.measureText(row).width);
    const room = Math.ceil(pixels * 0.3);
    const canvas = new OffscreenCanvas(Math.ceil(Math.max(...widths)) + 2 * room, Math.ceil(pixels * (1.2 * rows.length + 0.35)));
    const context = canvas.getContext('2d');
    prepare(context);
    rows.forEach((row, index) => context.fillText(row, centered ? (canvas.width - widths[index]) / 2 : room, pixels * (1.02 + 1.2 * index)));
    const handle = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, handle);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const name of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, name, gl.CLAMP_TO_EDGE);
    const fine = gl.getExtension('EXT_texture_filter_anisotropic');
    if (fine) gl.texParameterf(gl.TEXTURE_2D, fine.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    const unit = tall / pixels;
    const fit = Math.min(1, most / ((canvas.width - 2 * room) * unit));
    return { handle, width: canvas.width * unit * fit, height: canvas.height * unit * fit, room: room * unit * fit };
  };
  const names = plan.lights.map((light) => lettering(light.name, 0.86, { spacing: 0.06, most: 5.8 }));
  const labels = plan.lights.map((light) => light.steps.map((step) => lettering(step.text, 0.265, { centered: true, most: light.steps.length < 4 ? 2.3 : 1.62 })));
  const ends = plan.stops.map((stop) => stop.flight.at);

  /** How far something is that starts at `at` and takes `ms`. */
  const share = (now, at, ms) => ease((now - at) / ms);
  const line = (a, b, color, wide) => push(lines, ...a, ...b, ...color, 1, wide);
  const strip = (points, color, wide, from = 0, to = 1) => {
    if (to <= from) return;
    const last = points.length - 1;
    const at = (share_) => { const place = clamp(share_, 0, 1) * last; const index = Math.min(last - 1, Math.floor(place)); return mix(points[index], points[index + 1], place - index); };
    let before = at(from);
    for (let index = Math.floor(from * last) + 1; index < to * last; index += 1) { line(before, points[index], color, wide); before = points[index]; }
    line(before, at(to), color, wide);
  };
  const glow = (at, radius, color, kind = 0) => push(glows, ...at, ...color, 1, radius, kind);

  /** The lines of an icon, drawn up to `done`, on the picture plane of a light around `middle`. */
  const icon = (name, place, middle, radius, seconds, done, color, light) => {
    if (done <= 0) return;
    const { right, up } = place.axes;
    const shapes = ICONS[name](seconds);
    shapes.forEach((shape, index) => {
      const part = clamp(done * 1.7 - (0.7 * index) / shapes.length, 0, 1);
      if (part <= 0 || shape.light <= 0.01) return;
      const points = shape.points.map(([x, y]) => add(add(middle, right, x * radius), up, y * radius));
      strip(points, scaled(color, shape.light * light), 0.034 * radius * (shape.width ?? 1) + 0.006, 0, part);
    });
  };
  /** A thin ring around `middle`, tilted out of the picture plane, with a bright glint that travels along it. */
  const ring = (place, middle, radius, tilt, spin, seconds, color, light, done = 1) => {
    if (done <= 0) return;
    const { right, up, forward } = place.axes;
    const [ct, st] = [Math.cos(tilt), Math.sin(tilt)];
    const [cs, ss] = [Math.cos(spin), Math.sin(spin)];
    const u = add(scaled(right, cs), up, ss);
    const v = add(add(scaled(right, -ss * ct), up, cs * ct), forward, st);
    const count = 84;
    const glint = (seconds * 0.16 + spin) % 1;
    let before = null;
    for (let index = 0; index <= count * done; index += 1) {
      const angle = (index / count) * 2 * Math.PI;
      const point = add(add(middle, u, radius * Math.cos(angle)), v, radius * Math.sin(angle));
      const far = Math.min((((index / count - glint) % 1) + 1) % 1, (((glint - index / count) % 1) + 1) % 1);
      if (before) line(before, point, scaled(color, light * (0.55 + 2.4 * Math.exp(-far * far * 900) + 0.7 * Math.exp(-far * 12))), 0.016);
      before = point;
    }
    const angle = glint * 2 * Math.PI;
    if (done >= 1) glow(add(add(middle, u, radius * Math.cos(angle)), v, radius * Math.sin(angle)), 0.16, scaled(color, 1.5 * light), 1);
  };

  const core = [0, 0, 0];
  /** Everything at a time, as lines, glows, and flat pictures. The camera is not in it. */
  const compose = (now, distance) => {
    // From far away the writing would be too small to read, so only the lights are left.
    const legible = plan.meet && now >= plan.meet.at ? 0 : clamp((26 - distance) / 9, 0, 1);
    const parted = plan.meet ? share(now, plan.meet.at + 120, plan.meet.ms * 0.5) : 0;
    lines.count = 0;
    glows.count = 0;
    const sheets = [];
    const seconds = now / 1000;
    const { line: gold, text: ink } = colors;
    const begun = plan.window ? share(now, 500, 1700) : 1;
    for (const { a, b, light } of net.lines) line(a, b, scaled(gold, 0.16 * light * begun), 0.014);
    net.points.forEach((point, index) => glow(point, 0.09, scaled(gold, (0.5 + 0.4 * Math.sin(seconds * 1.3 + index)) * begun), 1));
    for (const { at, way, phase, size: radius } of net.dust) {
      const drift = seconds * 0.35 + phase * 20;
      const point = [at[0] + way[0] * 2.4 * Math.sin(drift * 0.4 + phase * 6), at[1] + way[1] * 2.4 * Math.sin(drift * 0.33) + 0.05 * seconds, at[2] + way[2] * 2.4 * Math.cos(drift * 0.37)];
      const twinkle = 0.45 + 0.55 * Math.sin(seconds * (0.8 + phase) + phase * 30) ** 2;
      glow(point, radius * 1.7, scaled(phase > 0.75 ? colors.dust : gold, 0.95 * twinkle * begun), 1);
    }

    // The middle, which the window becomes.
    const middle = plan.window ? share(now, plan.window.turnAt, plan.window.turnMs) : 1;
    if (middle > 0) {
      const beat = 1 + 0.08 * Math.sin(seconds * 2.1);
      glow([0, 0, 0], 3.4 * beat, scaled(gold, 0.55 * middle));
      glow([0, 0, 0], 1.1 * beat, scaled(ink, 2.6 * middle), 1);
      const flat = { axes: { right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, -1] } };
      [[1.5, 1.2, 0.3], [2.1, 1.35, 1.9], [2.7, 1.1, 3.4]].forEach(([radius, tilt, spin], index) => ring(flat, [0, 0, 0], radius, tilt, spin + seconds * (0.22 - index * 0.13), seconds, gold, 0.75 * middle * (1 - parted), middle));
    }

    plan.lights.forEach((light, index) => {
      const place = places[index];
      const come = plan.arrive ? share(now, plan.arrive[index], 1100) : 1;
      if (come <= 0) return;
      const stop = plan.stops.find((item) => item.light === index);
      const open = stop ? share(now, stop.open, 750) : 0;
      const [cos, sin] = [Math.cos((1 - come) * 2.6), Math.sin((1 - come) * 2.6)];
      const at = come < 1 ? [(place.light[0] * cos - place.light[1] * sin) * come, (place.light[0] * sin + place.light[1] * cos) * come, place.light[2] * come] : place.light;
      const settled = plan.arrive ? clamp((now - plan.arrive[index] - 1100) / 450, 0, 1) : 1;
      if (settled < 1) {
        const been = (tail) => {
          const back = ease((now - tail * 9 - plan.arrive[index]) / 1100);
          const [c, s] = [Math.cos((1 - back) * 2.6), Math.sin((1 - back) * 2.6)];
          return [(place.light[0] * c - place.light[1] * s) * back, (place.light[0] * s + place.light[1] * c) * back, place.light[2] * back];
        };
        for (let tail = 0; tail < 48; tail += 1) line(been(tail), been(tail + 1), scaled(accents[index], 1.6 * (1 - tail / 48) ** 1.6 * (1 - settled)), 0.17 * (1 - tail / 50));
      }
      const hot = accents[index];
      const flare = stop ? Math.exp(-(((now - stop.open - 160) / 260) ** 2)) : 0;
      const breath = 1 + 0.05 * Math.sin(seconds * 1.9 + index * 1.3);
      glow(at, 2.5 * breath, scaled(hot, (0.34 + 0.35 * flare) * come));
      glow(at, 1.25 * breath, scaled(gold, (0.42 + 0.6 * flare) * come));
      glow(at, 0.62, scaled(hot, (3 * (1 - open) + 1.4 * flare) * come), 1);
      const grown = 0.72 + 0.28 * open;
      const spun = seconds * 0.32;
      const near = share(now, plan.arrive ? plan.arrive[index] + 700 : -1, 700);
      ring(place, at, 1.02 * grown, 0.1, spun, seconds, gold, 1, near);
      ring(place, at, 1.3 * grown, 1.15, 0.5 - spun * 0.7, seconds + 3, gold, 0.8, near);
      ring(place, at, 1.42 * grown, 1.25, 2.3 + spun * 0.5, seconds + 7, mix(gold, hot, 0.5), 0.75, near);
      if (!stop) return;
      icon(light.symbol, place, place.light, 0.66, Math.max(0, seconds - stop.open / 1000), share(now, stop.open - 60, 950), mix(ink, hot, 0.25), 1.25);

      const named = share(now, stop.open + 60, 700);
      if (named > 0 && legible > 0) {
        const { right, up } = place.axes;
        const name = names[index];
        sheets.push({ item: name, middle: inWorld(place, [LIGHT[0] + 1.62 - name.room + name.width / 2, 1.18, 0.1]), right, up, reveal: named * 1.02, alpha: Math.min(1, named * 2) * legible, tint: scaled(colors.name, 1.15) });
      }
      light.steps.forEach((step, number) => {
        const land = stop.lands[number];
        const station = place.stations[number];
        const hit = Math.exp(-(((now - land - 90) / 190) ** 2));
        const done = share(now, land - 80, 620);
        if (done <= 0) return;
        const pulse = plan.run ? Math.exp(-(((now - plan.run.at - (plan.run.ms * (number + 0.6)) / light.steps.length) / 200) ** 2)) : 0;
        glow(station, 0.95, scaled(gold, 0.13 * done + 0.75 * hit + 0.4 * pulse));
        ring(place, station, STATION.radius, 0, 1.6 + number, seconds * 1.2 + number, gold, 1.15 + 1.6 * hit + 1.4 * pulse, share(now, land - 80, 480));
        icon(step.icon, place, station, 0.27, Math.max(0, (now - land) / 1000), done, ink, 1.2 + 0.8 * pulse);
        const label = labels[index][number];
        const { right, up } = place.axes;
        const written = share(now, land - 60, 460);
        if (legible > 0) sheets.push({ item: label, middle: add(station, up, -STATION.radius - 0.13 - label.height / 2 - 0.05 * (1 - written)), right, up, reveal: written * 1.02, alpha: Math.min(1, written * 2) * legible, tint: scaled(ink, 1.05) });
      });
    });

    // The line through everything: what is drawn stays lit, and a head of light leads it.
    const joined = plan.circle ? share(now, plan.circle.joinAt, 1100) : 0;
    for (const { points, from, to, kind } of pieces) {
      const done = now >= to ? 1 : ease((now - from) / (to - from));
      if (done <= 0) continue;
      strip(points, scaled(gold, kind === 'step' ? 1.15 : 0.95 * (1 - 0.72 * joined * (1 - legible))), kind === 'step' ? 0.026 : 0.03, parted, done);
      if (done >= 1) continue;
      const place = done * (points.length - 1);
      const head = mix(points[Math.floor(place)], points[Math.min(points.length - 1, Math.floor(place) + 1)], place % 1);
      glow(head, kind === 'step' ? 0.36 : 0.75, scaled(ink, 3), 1);
      const spark = random(Math.floor(from));
      for (let index = 0; index < (kind === 'step' ? 16 : 90); index += 1) {
        const born = index / (kind === 'step' ? 16 : 90);
        const age = done - born;
        const way = [spark() - 0.5, spark() - 0.5, spark() - 0.5];
        if (age > 0 && age < 0.3) glow(add(points[Math.floor(born * (points.length - 1))], way, age * (kind === 'step' ? 1.4 : 5)), 0.07, scaled(ink, 1.6 * (1 - age / 0.3)), 1);
      }
    }

    // The close: every light joins the others, and one light runs around them all.
    if (plan.circle) {
      const hub = [0, 0, 0];
      const around = places.map((place) => place.light);
      const way = around.flatMap((point, index) => {
        const next = around[(index + 1) % around.length];
        return Array.from({ length: 30 }, (_, step) => { const t = step / 30; return add(mix(point, next, t), mix(point, next, 0.5), 0.13 * Math.sin(Math.PI * t)); });
      });
      way.push(way[0]);
      if (joined > 0) {
        for (let index = 0; index < around.length; index += 1) {
          strip(way.slice(index * 30, index * 30 + 31), scaled(gold, 1.1 * (1 - legible) * (1 - parted)), 0.05, 0, joined);
          strip([hub, around[index]], scaled(gold, 0.55 * (1 - legible)), 0.03, 0, joined * (1 - parted));
        }
      }
      const run = (now - plan.circle.at) / plan.circle.ms;
      if (run > 0 && run < 1.25) {
        const at = clamp(ease(run * 0.5 + 0.25) * 1.27 - 0.13, 0, 1);
        const head = Math.min(1, at) * (way.length - 1);
        const fade = clamp(run * 6, 0, 1) * clamp((1.25 - run) * 5, 0, 1);
        for (let tail = 0; tail < 34; tail += 1) {
          const place = head - tail * 0.55;
          if (place < 0) break;
          glow(mix(way[Math.floor(place)], way[Math.min(way.length - 1, Math.floor(place) + 1)], place % 1), 1.5 * (1 - tail / 36), scaled(tail ? gold : ink, (tail ? 0.8 : 4) * (1 - tail / 34) * fade), 1);
        }
        around.forEach((point, index) => glow(point, 3, scaled(accents[index], 1.3 * fade * Math.exp(-(((head / 30 - index) * 2.4) ** 2)))));
      }
    }
    if (plan.meet && now >= plan.meet.at) {
      const { at, ms } = plan.meet;
      const past = (now - at) / ms;
      for (const { points, wait } of meeting) {
        const [begins, ends] = [0.1 * wait, 0.8 + 0.16 * wait];
        const head = clamp((past - begins) / (ends - begins), 0, 1) ** 1.6;
        if (head <= 0) continue;
        const tail = Math.min(head, clamp((past - ends + 0.12) / 0.42, 0, 1) ** 1.4);
        for (let step = 0; step < 6; step += 1) {
          strip(points, scaled(gold, 1.5 + 2.2 * ((step + 1) / 6) ** 4), 0.042, tail + ((head - tail) * step) / 6, tail + ((head - tail) * (step + 1)) / 6);
        }
        if (head < 1) glow(points[Math.round(head * (points.length - 1))], 0.34, scaled(ink, 2.6), 1);
      }
      const born = share(now, at + ms * 0.45, ms * 0.55) * (1 - share(now, at + ms + 80, 720));
      if (born > 0) { glow(core, 0.4 + 1.7 * born, scaled(ink, 7 * born), 1); glow(core, 1.5 + 5.5 * born, scaled(gold, 0.9 * born)); }
    }
    return sheets;
  };

  const point = (tool, eye, distance) => {
    gl.useProgram(tool.handle);
    gl.uniform3f(tool.at('eye'), ...eye.at);
    gl.uniform3f(tool.at('axisX'), ...eye.right);
    gl.uniform3f(tool.at('axisY'), ...eye.up);
    gl.uniform3f(tool.at('axisZ'), ...eye.forward);
    gl.uniform2f(tool.at('frame'), W, H);
    gl.uniform1f(tool.at('zoom'), zoom);
    gl.uniform1f(tool.at('reachFar'), Math.max(12, distance * 1.15));
  };
  const sheet = (eye, distance, { item, middle, right, up, width = item.width, height = item.height, alpha = 1, reveal = 1, tint = [1, 1, 1], part = [0, 0, 1, 1], molten = 0, radius = 0, text = true }) => {
    const tool = use.sheet;
    point(tool, eye, distance);
    bind(0, item, tool.at('source'));
    gl.uniform3f(tool.at('middle'), ...middle);
    gl.uniform3f(tool.at('sideX'), ...scaled(right, width / 2));
    gl.uniform3f(tool.at('sideY'), ...scaled(up, height / 2));
    gl.uniform2f(tool.at('extent'), width, height);
    gl.uniform4f(tool.at('part'), ...part);
    gl.uniform3f(tool.at('tint'), ...tint);
    gl.uniform3f(tool.at('melt'), ...scaled(colors.line, 2.2));
    for (const [name, value] of Object.entries({ alpha, reveal, molten, radius })) gl.uniform1f(tool.at(name), value);
    gl.uniform1i(tool.at('text'), text ? 1 : 0);
    gl.bindVertexArray(full);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };

  /** Draw the frame at `ms` into `output`. A moving camera is drawn up to 20 times inside the time the shutter is open. */
  const draw = (ms, output) => {
    const now = ms + (plan.startMs ?? 0);
    const sheets = compose(now, cameraAt(plan, places, now).distance);
    for (const thing of [lines, glows]) {
      gl.bindBuffer(gl.ARRAY_BUFFER, thing.buffer);
      gl.bufferData(gl.ARRAY_BUFFER, thing.data.subarray(0, thing.count * thing.row), gl.STREAM_DRAW);
    }
    const open = (1000 / (plan.shutter ?? plan.fps)) * 0.55;
    const marks = places.map((place) => place.center).concat([[0, 0, 0]]);
    const [first, last] = [eyeOf(cameraAt(plan, places, now)), eyeOf(cameraAt(plan, places, now + open))];
    const moved = marks.map((mark) => { const [a, b] = [onPicture(first, mark, size), onPicture(last, mark, size)]; return a.depth > 1 && b.depth > 1 && Math.abs(a.x - W / 2) < W ? Math.hypot(a.x - b.x, a.y - b.y) : 0; });
    const count = clamp(Math.ceil(Math.max(...moved) / (W / 850)), 1, 20);
    gl.disable(gl.DEPTH_TEST);
    for (let index = 0; index < count; index += 1) {
      const time = now + (count > 1 ? (open * index) / (count - 1) : 0);
      const camera = cameraAt(plan, places, time);
      const eye = eyeOf(camera);
      gl.bindFramebuffer(gl.FRAMEBUFFER, moment.frame);
      gl.viewport(0, 0, W, H);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendEquation(gl.MAX);
      gl.blendFunc(gl.ONE, gl.ONE);
      point(use.line, eye, camera.distance);
      gl.bindVertexArray(lines.shape);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, lines.count);
      gl.blendEquation(gl.FUNC_ADD);
      point(use.glow, eye, camera.distance);
      gl.bindVertexArray(glows.shape);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, glows.count);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      if (plan.window && opening) {
        const { area, turnAt, turnMs } = plan.window;
        const turn = share(time, turnAt, turnMs);
        const unit = plan.window.height / H;
        const small = 1 - 0.93 * share(time, turnAt - 300, turnMs + 250);
        const at = [(area.x + area.width / 2 - W / 2) * unit * small, (H / 2 - area.y - area.height / 2) * unit * small, 0];
        if (turn < 1) sheet(eye, camera.distance, { item: opening, middle: at, right: [1, 0, 0], up: [0, 1, 0], width: area.width * unit * small, height: area.height * unit * small,
          part: [area.x / W, area.y / H, area.width / W, area.height / H], molten: turn, alpha: 1 - turn ** 3, radius: area.radius * unit * small, text: false });
      }
      for (const item of sheets) sheet(eye, camera.distance, item);
      gl.disable(gl.BLEND);
      if (count === 1) break;
      if (index) { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); }
      cover(use.copy, whole, (tool) => { bind(0, moment, tool.at('source')); gl.uniform1f(tool.at('share'), 1 / count); });
      gl.disable(gl.BLEND);
    }
    const scene = count === 1 ? moment : whole;
    let from = scene;
    halves.forEach((into, index) => {
      cover(use.smaller, into, (tool) => { bind(0, from, tool.at('source')); gl.uniform2f(tool.at('pixel'), 1 / from.width, 1 / from.height); gl.uniform1f(tool.at('cut'), index ? 0 : 0.5); });
      from = into;
    });
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    for (let index = halves.length - 1; index > 0; index -= 1) {
      cover(use.larger, halves[index - 1], (tool) => { bind(0, halves[index], tool.at('source')); gl.uniform2f(tool.at('pixel'), 1 / halves[index].width, 1 / halves[index].height); gl.uniform1f(tool.at('share'), 0.86); });
    }
    gl.disable(gl.BLEND);
    const eye = eyeOf(cameraAt(plan, places, now));
    cover(use.finish, output, (tool) => {
      bind(0, scene, tool.at('scene'));
      bind(1, halves[0], tool.at('bloom'));
      gl.uniform3f(tool.at('axisX'), ...eye.right);
      gl.uniform3f(tool.at('axisY'), ...eye.up);
      gl.uniform3f(tool.at('axisZ'), ...eye.forward);
      gl.uniform3f(tool.at('space'), ...colors.space);
      gl.uniform3f(tool.at('edge'), ...colors.edge);
      gl.uniform3f(tool.at('warm'), ...colors.line);
      gl.uniform2f(tool.at('frame'), W, H);
      gl.uniform1f(tool.at('zoom'), zoom);
      gl.uniform1f(tool.at('seconds'), now / 1000);
      const awake = plan.window ? share(now, plan.window.holdMs + 100, 1300) : 1;
      gl.uniform1f(tool.at('awake'), awake);
      gl.uniform1f(tool.at('strength'), (plan.bloom ?? 0.16) * awake);
    });
    gl.bindVertexArray(null);
  };
  const close = () => {
    for (const item of [moment, whole, ...halves, ...names, ...labels.flat()]) release(item);
    for (const thing of [lines, glows]) { gl.deleteBuffer(thing.buffer); gl.deleteVertexArray(thing.shape); }
    gl.deleteVertexArray(full);
    gl.deleteBuffer(corners);
    for (const tool of Object.values(use)) gl.deleteProgram(tool.handle);
  };
  return { draw, close, ends };
}
