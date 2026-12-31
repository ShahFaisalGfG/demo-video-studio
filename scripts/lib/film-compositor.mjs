// The film compositor: runs inside the isolated Chromium and draws every frame of a clip with WebGL 2.
//
// FFmpeg's zoompan, crop, and scale move a picture by whole pixels, which makes small text tremble in a slow zoom. Here
// the page is resampled with a two-pass Lanczos filter at the exact position of the camera, so it moves between the
// pixels and stays sharp. A last pass converts the frame to the video's own YUV layout on the GPU, and the frames go to
// FFmpeg over a local WebSocket, which carries only what changed since the frame before: the socket is the slowest part
// of the way, and most of a screen is flat even while the camera moves. All textures keep their first row at the top.

import { openFlight } from './flight-scene.mjs';

const VERTEX = `#version 300 es
in vec2 corner; uniform vec4 area; uniform vec2 frame; out vec2 place;
void main() { place = corner * 0.5 + 0.5; vec2 at = (area.xy + place * area.zw) / frame; gl_Position = vec4(at * 2.0 - 1.0, 0.0, 1.0); }`;

const KERNEL = `
float lanczos(float x, float a) {
  x = abs(x) / a;
  if (x >= 2.0) return 0.0;
  if (x < 1e-4) return 1.0;
  float p = 3.14159265 * x;
  return 2.0 * sin(p) * sin(p * 0.5) / (p * p);
}`;

/** One direction of the resampling: output pixel n reads the source around `map.x * n + map.y`. */
const RESAMPLE = `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D source; uniform vec2 map; uniform bool vertical; uniform vec2 extent; out vec4 color;${KERNEL}
void main() {
  float along = vertical ? gl_FragCoord.y : gl_FragCoord.x;
  int across = int(vertical ? gl_FragCoord.x : gl_FragCoord.y);
  float center = map.x * along + map.y - 0.5;
  float a = max(1.0, map.x);
  int base = int(floor(center));
  int reach = int(ceil(2.0 * a));
  int last = int(vertical ? extent.y : extent.x) - 1;
  vec4 sum = vec4(0.0); float total = 0.0;
  for (int i = 1 - reach; i <= reach; i++) {
    float weight = lanczos(float(base + i) - center, a);
    int at = clamp(base + i, 0, last);
    sum += weight * texelFetch(source, vertical ? ivec2(across, at) : ivec2(at, across), 0);
    total += weight;
  }
  color = clamp(sum / total, 0.0, 1.0);
}`;

const COMPOSE = `#version 300 es
precision highp float;
uniform sampler2D pageFrom, pageTo, bar, net;
uniform vec2 frame, tile, drift, glowAt, sun; uniform vec3 camera, view; uniform vec4 window, spot, spotStyle, ring, ringColor, glow, netTint;
uniform vec3 color, edge; uniform float mixing, barHeight, radius, unit, parallax, border; uniform bool showWindow; out vec4 result;
float box(vec2 p, vec4 b, float r) { vec2 q = abs(p - b.xy - b.zw * 0.5) - b.zw * 0.5 + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
float noise(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  vec2 at = gl_FragCoord.xy;
  ivec2 pixel = ivec2(at);
  vec2 stage = camera.xy + (at - frame * 0.5) / camera.z;
  vec2 back = frame * 0.5 + ((stage - frame * 0.5) * parallax + (at - frame * 0.5) * (1.0 - parallax));
  vec2 away = (back - frame * 0.5) / frame;
  vec3 c = mix(color, edge, smoothstep(0.1, 0.85, length(away)));
  vec2 g = (back - glowAt * frame) / (sun * frame);
  c += glow.rgb * glow.a * exp(-dot(g, g) * 2.5);
  if (netTint.a > 0.0) c += netTint.rgb * netTint.a * texture(net, (back + drift) / tile).a * (0.35 + 0.65 * smoothstep(0.0, 0.6, length(away)));
  if (showWindow) {
    float soft = 1.0 / camera.z;
    float d = box(stage, window, radius);
    float far = box(stage - vec2(0.0, 16.0 * unit), window, radius);
    float near = box(stage - vec2(0.0, 3.0 * unit), window, radius);
    c *= 1.0 - 0.55 * exp(-pow(max(far, 0.0) / (34.0 * unit), 2.0)) * step(0.0, d);
    c *= 1.0 - 0.45 * exp(-pow(max(near, 0.0) / (7.0 * unit), 2.0)) * step(0.0, d);
    vec3 inner = texelFetch(pageTo, pixel, 0).rgb;
    if (mixing > 0.0) inner = mix(texelFetch(pageFrom, pixel, 0).rgb, inner, mixing);
    vec2 page = (view.xy + (at - frame * 0.5) / view.z - window.xy - vec2(0.0, barHeight)) / unit;
    if (barHeight > 0.0) inner = mix(texelFetch(bar, pixel, 0).rgb, inner, clamp((stage.y - window.y - barHeight) / soft + 0.5, 0.0, 1.0));
    if (spotStyle.y > 0.0) {
      vec4 lit = vec4(spot.xy - spotStyle.z, spot.zw + 2.0 * spotStyle.z);
      inner *= 1.0 - spotStyle.y * smoothstep(-1.0, 16.0, box(page, lit, spotStyle.x));
    }
    if (ringColor.a > 0.0) {
      float r = length(page - ring.xy);
      float line = 1.0 - smoothstep(0.0, ring.w, abs(r - ring.z));
      inner = mix(inner, ringColor.rgb, ringColor.a * max(line, 0.22 * (1.0 - smoothstep(ring.z - 1.0, ring.z, r))));
    }
    float top = 1.0 - smoothstep(0.0, window.w * 0.5, stage.y - window.y);
    inner += border * (0.4 + 0.6 * top) * (1.0 - smoothstep(0.0, 1.4 * unit, -d));
    c = mix(c, inner, clamp(0.5 - d / soft, 0.0, 1.0));
    c += (noise(at) - 0.5) / 255.0 * step(0.0, d);
  } else c += (noise(at) - 0.5) / 255.0;
  result = vec4(c, 1.0);
}`;

/** A picture with transparency drawn over the frame: pointer, card text, card line, light. */
const LAYER = `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D source; uniform vec2 extent; uniform vec4 area; uniform float alpha, reveal; uniform vec4 fill; uniform bool plain, sun;
in vec2 place; out vec4 color;${KERNEL}
void main() {
  if (place.x > reveal) discard;
  if (plain) {
    // A light fades from its edges to its middle.
    float strength = sun ? smoothstep(0.0, 1.0, alpha * 2.1 - 1.1 * length((place - 0.5) * vec2(1.5, 1.2))) : alpha;
    color = vec4(fill.rgb * fill.a, fill.a) * strength;
    return;
  }
  vec2 step2 = extent / area.zw;
  vec2 center = place * extent - 0.5;
  vec2 a = max(vec2(1.0), step2);
  ivec2 base = ivec2(floor(center));
  ivec2 reach = ivec2(ceil(2.0 * a));
  vec4 sum = vec4(0.0); float total = 0.0;
  for (int y = 1 - reach.y; y <= reach.y; y++) {
    float wy = lanczos(float(base.y + y) - center.y, a.y);
    for (int x = 1 - reach.x; x <= reach.x; x++) {
      float weight = wy * lanczos(float(base.x + x) - center.x, a.x);
      ivec2 at = base + ivec2(x, y);
      total += weight;
      if (at.x >= 0 && at.y >= 0 && at.x < int(extent.x) && at.y < int(extent.y)) sum += weight * texelFetch(source, at, 0);
    }
  }
  sum = clamp(sum / total, 0.0, 1.0);
  color = vec4(min(sum.rgb, vec3(sum.a)), sum.a) * alpha;
}`;

/** RGB to BT.709 limited-range 4:2:0, four bytes to a pixel: the Y plane, then U, then V. */
const CONVERT = `#version 300 es
precision highp float; uniform sampler2D source; uniform vec2 frame; out vec4 bytes;
const vec3 Y = vec3(0.182586, 0.614231, 0.062007), U = vec3(-0.100644, -0.338572, 0.439216), V = vec3(0.439216, -0.398942, -0.040274);
vec3 rgb(int x, int y) { return texelFetch(source, ivec2(x, y), 0).rgb; }
void main() {
  int x = int(gl_FragCoord.x), y = int(gl_FragCoord.y), w = int(frame.x), h = int(frame.y);
  vec4 packed = vec4(0.0);
  if (y < h) { for (int k = 0; k < 4; k++) packed[k] = dot(rgb(x * 4 + k, y), Y) + 16.0 / 255.0; bytes = packed; return; }
  int index = (y - h) * w + x * 4, plane = (w / 2) * (h / 2);
  bool first = index < plane;
  if (!first) index -= plane;
  for (int k = 0; k < 4; k++) {
    int cx = ((index + k) % (w / 2)) * 2, cy = ((index + k) / (w / 2)) * 2;
    packed[k] = dot((rgb(cx, cy) + rgb(cx + 1, cy) + rgb(cx, cy + 1) + rgb(cx + 1, cy + 1)) * 0.25, first ? U : V) + 128.0 / 255.0;
  }
  bytes = packed;
}`;

const POINTER_BOX = 32;
const ARROW_HEIGHT = 20;
const HOTSPOT = { default: { x: 6, y: 4 }, pointer: { x: 12.6, y: 3.6 }, text: { x: 16, y: 16 } };

function rounded(context, x, y, width, height, radius) {
  context.beginPath();
  context.roundRect(x, y, width, height, radius);
}

/** Draw a pointer: a dark arrow, a white hand, or a text bar, each with an outline and a soft shadow. */
function drawPointer(style, pixels) {
  const canvas = new OffscreenCanvas(pixels, pixels);
  const context = canvas.getContext('2d');
  context.scale(pixels / POINTER_BOX, pixels / POINTER_BOX);
  const layer = new OffscreenCanvas(pixels, pixels);
  const shape = layer.getContext('2d');
  shape.scale(pixels / POINTER_BOX, pixels / POINTER_BOX);
  shape.lineJoin = 'round';
  shape.lineCap = 'round';
  if (style === 'pointer') {
    const parts = [[11, 3, 3.3, 14, 1.65], [14, 9.4, 3.2, 9, 1.6], [17, 10.2, 3.1, 8, 1.55], [19.9, 11.4, 2.9, 7, 1.45], [11, 13.4, 11.8, 10.4, 4.4]];
    const trace = (draw) => {
      for (const [x, y, width, height, radius] of parts) { rounded(shape, x, y, width, height, radius); draw(); }
      shape.save();
      shape.translate(9.9, 16.4);
      shape.rotate(-0.62);
      rounded(shape, -1.7, -3.6, 3.4, 9.6, 1.7);
      draw();
      shape.restore();
    };
    shape.strokeStyle = '#101418';
    shape.lineWidth = 2.2;
    trace(() => shape.stroke());
    shape.fillStyle = '#ffffff';
    trace(() => shape.fill());
    shape.lineWidth = 0.8;
    for (const x of [14.15, 17.05, 19.95]) { shape.beginPath(); shape.moveTo(x, 12.4); shape.lineTo(x, 16.6); shape.stroke(); }
  } else if (style === 'text') {
    const bar = () => {
      shape.beginPath();
      shape.moveTo(12.6, 6.6); shape.quadraticCurveTo(16, 6.6, 16, 9.2); shape.quadraticCurveTo(16, 6.6, 19.4, 6.6);
      shape.moveTo(16, 9); shape.lineTo(16, 23);
      shape.moveTo(12.6, 25.4); shape.quadraticCurveTo(16, 25.4, 16, 22.8); shape.quadraticCurveTo(16, 25.4, 19.4, 25.4);
      shape.stroke();
    };
    shape.strokeStyle = '#ffffff'; shape.lineWidth = 3.4; bar();
    shape.strokeStyle = '#101418'; shape.lineWidth = 1.5; bar();
  } else {
    shape.beginPath();
    for (const [x, y] of [[6, 4], [6, 22], [10.3, 18], [13.3, 24.6], [16.3, 23.3], [13.4, 16.9], [19.2, 16.6]]) shape.lineTo(x, y);
    shape.closePath();
    shape.strokeStyle = '#ffffff'; shape.lineWidth = 2.4; shape.stroke();
    shape.fillStyle = '#101418'; shape.fill();
  }
  context.shadowColor = 'rgba(0, 0, 0, 0.45)';
  context.shadowBlur = (pixels / POINTER_BOX) * 2.4;
  context.shadowOffsetY = (pixels / POINTER_BOX) * 1.1;
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.drawImage(layer, 0, 0);
  return canvas;
}

/** Draw the browser bar of the window: three lights and the address. */
function drawBar(bar, width, height, unit) {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d');
  context.scale(unit, unit);
  const [w, h] = [width / unit, height / unit];
  context.fillStyle = bar.color ?? '#1b2330';
  context.fillRect(0, 0, w, h);
  if (bar.lights !== false) {
    ['#ff5f57', '#febc2e', '#28c840'].forEach((color, index) => {
      context.fillStyle = color;
      context.beginPath();
      context.arc(24 + index * 20, h / 2, 6, 0, 2 * Math.PI);
      context.fill();
    });
  }
  if (bar.url) {
    context.fillStyle = bar.fieldColor ?? 'rgba(255, 255, 255, 0.07)';
    rounded(context, w * 0.27, h * 0.17, w * 0.46, h * 0.66, h * 0.33);
    context.fill();
    context.fillStyle = bar.textColor ?? '#d7dee9';
    context.font = `500 ${Math.round(h * 0.34)}px system-ui, "Segoe UI", Roboto, Arial, sans-serif`;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(bar.url, w / 2, h * 0.52);
  }
  return canvas;
}

/** Draw one tile of a net of points and lines that repeats without a seam; only its opacity is used. */
function drawNet(net, size) {
  const canvas = new OffscreenCanvas(size, size);
  const context = canvas.getContext('2d');
  let state = net.seed ?? 11;
  const random = () => { state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0; return ((state ^ (state >>> 13)) >>> 0) / 4294967296; };
  const points = Array.from({ length: net.points ?? 46 }, () => ({ x: random() * size, y: random() * size, r: 1.4 + random() * 2.6 }));
  const reach = size * (net.reach ?? 0.2);
  for (const dx of [-size, 0, size]) {
    for (const dy of [-size, 0, size]) {
      for (const a of points) {
        context.fillStyle = 'rgba(255, 255, 255, 0.95)';
        context.beginPath();
        context.arc(a.x + dx, a.y + dy, a.r, 0, 2 * Math.PI);
        context.fill();
        for (const b of points) {
          for (const bx of [-size, 0, size]) {
            for (const by of [-size, 0, size]) {
              const distance = Math.hypot(b.x + bx - a.x, b.y + by - a.y);
              if (distance < 1 || distance > reach || b.x + bx < a.x) continue;
              context.strokeStyle = `rgba(255, 255, 255, ${(0.55 * (1 - distance / reach)).toFixed(3)})`;
              context.lineWidth = 1.6;
              context.beginPath();
              context.moveTo(a.x + dx, a.y + dy);
              context.lineTo(b.x + bx + dx, b.y + by + dy);
              context.stroke();
            }
          }
        }
      }
    }
  }
  return canvas;
}

/** A CSS color as four numbers from 0 to 1. */
function rgba(color) {
  const context = new OffscreenCanvas(1, 1).getContext('2d', { colorSpace: 'srgb' });
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
  return [r / 255, g / 255, b / 255, a / 255];
}

/**
 * The words of `next` that differ from `last`, as runs of [words to skip, words that follow, the words]. A short equal
 * stretch stays in its run. film-render.mjs puts the frame together again.
 */
export function changedWords(next, last, room) {
  let size = 0;
  let at = 0;
  let seen = 0;
  const { length } = next;
  while (at < length) {
    while (at < length && next[at] === last[at]) at += 1;
    if (at === length) break;
    const start = at;
    let end = at + 1;
    for (at = end; at < length && at - end < 4; at += 1) if (next[at] !== last[at]) end = at + 1;
    room[size] = start - seen;
    room[size + 1] = end - start;
    room.set(next.subarray(start, end), size + 2);
    size += 2 + end - start;
    seen = end;
    at = end;
  }
  return room.subarray(0, size);
}

const pause = () => new Promise((resolve) => { const { port1, port2 } = new MessageChannel(); port1.onmessage = resolve; port2.postMessage(0); });

/** Open a compositor for frames of `size`; `socketUrl` receives the finished frames. */
export async function openCompositor({ size, socketUrl }) {
  const { width: W, height: H } = size;
  const canvas = new OffscreenCanvas(W, H);
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
  if (!gl) throw new Error('WebGL 2 is not available in this browser.');
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unknown';
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);

  const program = (fragment) => {
    const handle = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      gl.attachShader(handle, shader);
    }
    gl.bindAttribLocation(handle, 0, 'corner');
    gl.linkProgram(handle);
    if (!gl.getProgramParameter(handle, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(handle));
    const places = new Map();
    return { handle, at: (name) => { if (!places.has(name)) places.set(name, gl.getUniformLocation(handle, name)); return places.get(name); } };
  };
  const programs = { resample: program(RESAMPLE), compose: program(COMPOSE), layer: program(LAYER), convert: program(CONVERT) };
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const texture = (source, { smooth = false, premultiply = false } = {}) => {
    const handle = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, handle);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, smooth ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, smooth ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST);
    if (smooth) gl.generateMipmap(gl.TEXTURE_2D);
    return { handle, width: source.width, height: source.height };
  };
  const target = (width, height) => {
    const handle = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, handle);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    const frame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, handle, 0);
    return { handle, frame, width, height, key: null };
  };
  const release = (item) => { if (item.frame) gl.deleteFramebuffer(item.frame); gl.deleteTexture(item.handle); };
  const bind = (unit, item, place) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, item.handle); gl.uniform1i(place, unit); };
  const draw = (use, into, area = [0, 0, into.width, into.height]) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, into.frame);
    gl.viewport(0, 0, into.width, into.height);
    gl.uniform4f(use.at('area'), ...area);
    gl.uniform2f(use.at('frame'), into.width, into.height);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };

  const pages = [target(W, H), target(W, H)];
  const barFrame = target(W, H);
  const output = target(W, H);
  const packed = target(W / 4, (H * 3) / 2);
  const blank = texture(new ImageData(1, 1));
  let between = null;

  /** Resample `source` into a whole frame; `map` gives the source position of an output pixel in both directions. */
  const resample = (source, into, map) => {
    if (between?.height !== source.height) {
      if (between) release(between);
      between = target(W, source.height);
    }
    const use = programs.resample;
    gl.useProgram(use.handle);
    gl.uniform2f(use.at('extent'), source.width, source.height);
    // Only the rows the second pass reads are worth drawing.
    const pad = Math.ceil(2 * Math.max(1, map.sy)) + 1;
    const first = Math.max(0, Math.floor(map.y) - pad);
    const last = Math.min(source.height, Math.ceil(map.sy * H + map.y) + pad);
    if (last <= first) return;
    bind(0, source, use.at('source'));
    gl.uniform1i(use.at('vertical'), 0);
    gl.uniform2f(use.at('map'), map.sx, map.x);
    draw(use, between, [0, first, W, last - first]);
    bind(0, between, use.at('source'));
    gl.uniform1i(use.at('vertical'), 1);
    gl.uniform2f(use.at('map'), map.sy, map.y);
    draw(use, into);
  };

  /** Where output pixels fall on a picture that covers `width` stage pixels from `origin`. */
  const mapping = (camera, origin, density) => ({ sx: density / camera.scale, sy: density / camera.scale,
    x: (camera.x - W / 2 / camera.scale - origin.x) * density, y: (camera.y - H / 2 / camera.scale - origin.y) * density });

  const socket = new WebSocket(socketUrl);
  socket.binaryType = 'arraybuffer';
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('The frame socket did not open.')); });
  const frameBytes = (W * H * 3) / 2;
  const slots = Array.from({ length: 3 }, () => {
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, frameBytes, gl.STREAM_READ);
    return { buffer, fence: null };
  });
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);

  let next = new Uint8Array(frameBytes);
  let last = new Uint8Array(frameBytes);
  const room = new Uint32Array(frameBytes / 2);
  const collect = async (slot) => {
    if (!slot.fence) return;
    for (;;) {
      const status = gl.clientWaitSync(slot.fence, gl.SYNC_FLUSH_COMMANDS_BIT, 0);
      if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) break;
      if (status === gl.WAIT_FAILED || gl.isContextLost()) throw new Error('The GPU stopped while it was drawing.');
      await pause();
    }
    gl.deleteSync(slot.fence);
    slot.fence = null;
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.buffer);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, next);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    while (socket.bufferedAmount > 3 * frameBytes) await pause();
    if (socket.readyState !== WebSocket.OPEN) throw new Error('The frame socket closed.');
    // An empty message still counts as a frame: nothing changed.
    socket.send(changedWords(new Uint32Array(next.buffer), new Uint32Array(last.buffer), room));
    [next, last] = [last, next];
  };

  /** Send the frame in `output` on its way, converted to the video's layout; `index` counts the frames of a clip. */
  const emit = async (index) => {
    gl.useProgram(programs.convert.handle);
    bind(0, output, programs.convert.at('source'));
    gl.bindFramebuffer(gl.FRAMEBUFFER, packed.frame);
    gl.viewport(0, 0, packed.width, packed.height);
    gl.uniform4f(programs.convert.at('area'), 0, 0, W, H);
    gl.uniform2f(programs.convert.at('frame'), W, H);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    const slot = slots[index % slots.length];
    await collect(slot);
    gl.bindFramebuffer(gl.FRAMEBUFFER, packed.frame);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.buffer);
    gl.readPixels(0, 0, packed.width, packed.height, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    slot.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
  };
  /** Wait for the last frames of a clip. */
  const settle = async (count) => {
    for (let index = count; index < count + slots.length; index += 1) await collect(slots[index % slots.length]);
  };

  const picture = async (url) => createImageBitmap(await (await fetch(url)).blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });

  /** Draw one clip: `frames` holds the state of every frame, `plates` the addresses of the page pictures. */
  const render = async ({ layout, look, frames, plates = [], fps, pointer, layers = [] }) => {
    const { unit, window: area, page, bar, barHeight, radius, inside } = layout;
    // Where the camera moves inside the window, the stage around it rests.
    const rest = inside ? { x: W / 2, y: H / 2, scale: 1 } : null;
    const loaded = new Map();
    const pending = new Map();
    const order = [];
    for (const { to } of frames) if (to !== undefined && order.at(-1) !== to) order.push(to);
    let shown = 0;
    // Pictures are decoded ahead of the frame that shows them; a scroll needs a new one for every frame.
    const prefetch = (plate) => {
      if (order[shown] !== plate) shown += 1;
      for (const next of order.slice(shown, shown + 6)) {
        if (!loaded.has(next) && !pending.has(next)) pending.set(next, picture(plates[next]));
      }
    };
    const plateTexture = async (plate) => {
      if (!loaded.has(plate)) {
        const bitmap = await (pending.get(plate) ?? picture(plates[plate]));
        pending.delete(plate);
        loaded.set(plate, texture(bitmap));
        bitmap.close();
      }
      const item = loaded.get(plate);
      loaded.delete(plate);
      loaded.set(plate, item);
      return item;
    };
    const barTexture = bar ? texture(drawBar(bar, Math.round(area.width), Math.round(barHeight), unit)) : null;
    const net = look.net ? texture(drawNet(look.net, 2048), { smooth: true }) : null;
    if (net) { gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT); }
    const pointers = pointer ? Object.fromEntries(['default', 'pointer', 'text'].map((style) => [style, texture(drawPointer(style, 384), { premultiply: true })])) : {};
    const pictures = [];
    for (const layer of layers) pictures.push(layer.url ? texture(await picture(layer.url), { premultiply: true }) : null);
    const colors = { color: rgba(look.color), edge: rgba(look.edge), glow: rgba(look.glow?.color ?? 'transparent'),
      net: rgba(look.net?.color ?? 'transparent'), ring: rgba(pointer?.rippleColor ?? 'transparent'), light: rgba(look.light ?? 'white') };
    for (const item of [...pages, barFrame]) item.key = null;
    last.fill(0);

    const pageFrame = async (plate, camera, avoid) => {
      const key = `${plate}|${camera.x}|${camera.y}|${camera.scale}`;
      const kept = pages.find((item) => item.key === key);
      if (kept) return kept;
      const into = pages.find((item) => item !== avoid) ?? pages[0];
      const source = await plateTexture(plate);
      resample(source, into, mapping(camera, page, source.width / (layout.viewport.width * unit)));
      into.key = key;
      return into;
    };
    const layerDraw = (item, rect, alpha, { reveal = 1, fill = null, sun = false } = {}) => {
      const use = programs.layer;
      gl.useProgram(use.handle);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      bind(0, item ?? blank, use.at('source'));
      gl.uniform2f(use.at('extent'), item?.width ?? 1, item?.height ?? 1);
      gl.uniform1f(use.at('alpha'), alpha);
      gl.uniform1f(use.at('reveal'), reveal);
      gl.uniform1i(use.at('plain'), fill ? 1 : 0);
      gl.uniform1i(use.at('sun'), sun ? 1 : 0);
      gl.uniform4f(use.at('fill'), ...(fill ?? [0, 0, 0, 0]));
      draw(use, output, rect);
      gl.disable(gl.BLEND);
    };

    for (const [index, frame] of frames.entries()) {
      const { camera } = frame;
      const stage = rest ?? camera;
      let to = blank;
      let from = blank;
      if (frame.to !== undefined) {
        prefetch(frame.to);
        to = await pageFrame(frame.to, camera, null);
        if (frame.mix > 0) from = await pageFrame(frame.from, camera, to);
        while (loaded.size > 5) { const oldest = loaded.keys().next().value; release(loaded.get(oldest)); loaded.delete(oldest); }
        if (barTexture) {
          const key = `${stage.x}|${stage.y}|${stage.scale}`;
          if (barFrame.key !== key) resample(barTexture, barFrame, mapping(stage, area, barTexture.width / area.width));
          barFrame.key = key;
        }
      }
      const use = programs.compose;
      gl.useProgram(use.handle);
      bind(0, from, use.at('pageFrom'));
      bind(1, to, use.at('pageTo'));
      bind(2, barTexture ? barFrame : blank, use.at('bar'));
      bind(3, net ?? blank, use.at('net'));
      const seconds = index / fps;
      const set = (name, ...values) => gl[`uniform${values.length}f`](use.at(name), ...values);
      set('camera', stage.x, stage.y, stage.scale);
      set('view', camera.x, camera.y, camera.scale);
      set('window', area.x, area.y, area.width, area.height);
      set('color', ...colors.color.slice(0, 3));
      set('edge', ...colors.edge.slice(0, 3));
      set('glow', ...colors.glow);
      set('glowAt', look.glow?.x ?? 0.5, look.glow?.y ?? 0.5);
      set('sun', look.glow?.width ?? 0.5, look.glow?.height ?? 0.5);
      set('netTint', ...colors.net);
      const tile = (look.net?.tile ?? 0.55) * W;
      set('tile', tile, tile);
      set('drift', (look.net?.drift ?? 6) * seconds * (W / 1920), (look.net?.drift ?? 6) * 0.45 * seconds * (W / 1920));
      set('parallax', look.parallax ?? 0.4);
      set('mixing', frame.mix ?? 0);
      set('barHeight', barHeight);
      set('radius', radius);
      set('unit', unit);
      set('border', look.border ?? 0.09);
      gl.uniform1i(use.at('showWindow'), frame.to === undefined ? 0 : 1);
      const { spotlight, ring } = frame;
      set('spot', spotlight?.x ?? 0, spotlight?.y ?? 0, spotlight?.width ?? 0, spotlight?.height ?? 0);
      set('spotStyle', spotlight?.radius ?? 0, spotlight?.dim ?? 0, spotlight?.padding ?? 0, 0);
      const grown = ring ? 1 - (1 - ring.share) ** 3 : 0;
      set('ring', ring?.x ?? 0, ring?.y ?? 0, ring ? (pointer.rippleSize / 2) * (0.25 + 0.75 * grown) : 0, 3.2);
      set('ringColor', ...colors.ring.slice(0, 3), ring ? colors.ring[3] * (1 - ring.share) ** 1.5 : 0);
      draw(use, output);

      const placed = frame.pointer;
      if (placed && placed.alpha > 0.003) {
        const box = (pointer.size / ARROW_HEIGHT) * POINTER_BOX * unit * camera.scale * placed.scale;
        const spot = HOTSPOT[placed.cursor] ?? HOTSPOT.default;
        const x = (page.x + placed.x * unit - camera.x) * camera.scale + W / 2;
        const y = (page.y + placed.y * unit - camera.y) * camera.scale + H / 2;
        if (inside) { gl.enable(gl.SCISSOR_TEST); gl.scissor(Math.round(inside.x), Math.round(inside.y), Math.round(inside.width), Math.round(inside.height)); }
        layerDraw(pointers[placed.cursor] ?? pointers.default, [x - (spot.x / POINTER_BOX) * box, y - (spot.y / POINTER_BOX) * box, box, box], placed.alpha);
        gl.disable(gl.SCISSOR_TEST);
      }
      for (const [place, layer] of layers.entries()) {
        if (layer.onStage) {
          layerDraw(pictures[place], [(layer.x - stage.x) * stage.scale + W / 2, (layer.y - stage.y) * stage.scale + H / 2,
            layer.width * stage.scale, layer.height * stage.scale], 1);
          continue;
        }
        const state = frame.layers[place];
        if (state.alpha <= 0.003 || state.reveal <= 0) continue;
        const grow = state.scale ?? 1;
        const [x, y] = [W / 2 + (layer.x - W / 2) * grow, H / 2 + (layer.y - H / 2) * grow];
        layerDraw(pictures[place], [x, y, layer.width * grow, layer.height * grow], state.alpha,
          { reveal: state.reveal ?? 1, fill: layer.fill ? rgba(layer.fill) : null });
      }
      if (frame.light > 0.002) layerDraw(null, [0, 0, W, H], frame.light, { fill: colors.light, sun: true });

      await emit(index);
    }
    await settle(frames.length);
    for (const item of [...loaded.values(), ...Object.values(pointers), ...pictures, barTexture, net]) if (item) release(item);
    if (gl.getError()) throw new Error('The GPU reported a drawing error.');
    return frames.length;
  };

  /** Draw one flight scene: `plan` from film-flight.mjs, `opening` the address of the window picture it starts from. */
  const flight = async ({ plan, opening = null, frames }) => {
    const sheet = opening ? texture(await picture(opening), { smooth: true, premultiply: true }) : null;
    const scene = openFlight(gl, { size, plan, window: sheet, release });
    last.fill(0);
    for (let index = 0; index < frames; index += 1) {
      scene.draw((index * 1000) / plan.fps, output);
      gl.bindVertexArray(null);
      await emit(index);
    }
    await settle(frames);
    scene.close();
    if (sheet) release(sheet);
    if (gl.getError()) throw new Error('The GPU reported a drawing error.');
    return frames;
  };
  return { renderer, render, flight };
}
