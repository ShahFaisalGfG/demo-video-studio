// Film render: draws a planned clip or card in the isolated Chromium and writes it with FFmpeg.
//
// One renderer keeps its browser open for a whole video. The page loads the compositor and the pictures from a local
// server that only this process can reach, and sends finished YUV frames back over a WebSocket, straight into FFmpeg.

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import ffmpegPath from 'ffmpeg-static';
import { cardParts } from './cards.mjs';
import { COLOR_ARGS } from './encoder.mjs';
import { textLayers } from './film-cards.mjs';
import { ease } from './film-motion.mjs';
import { filmLayout, frameAt } from './film-schedule.mjs';
import { browsersDir, demoVideoHome } from './npm-env.mjs';
import { headlineHtml } from './sharp-capture.mjs';

const LIB = path.dirname(fileURLToPath(import.meta.url));
/** The modules the page loads; nothing else of this folder is served. */
const MODULES = ['film-compositor.mjs', 'flight-scene.mjs', 'flight-icons.mjs', 'flight-motion.mjs', 'film-ease.mjs'];
const SOCKET_KEY = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const LOOK = { color: '#111a2e', edge: '#070b16', glow: { color: 'rgba(86, 120, 190, 0.22)', x: 0.5, y: 0.35, width: 0.7, height: 0.7 },
  net: null, parallax: 0.4, border: 0.09 };

/** Times a quarter frame before some frames: "the first frame from here on" is then always the right one. */
export const cutTimes = (cuts, fps) => cuts.map((cut) => ((cut - 0.25) / fps).toFixed(6)).join(',');

/** Browser switches that give WebGL the graphics card; without one Chromium draws in software, slower but the same. */
export function graphicsArgs(platform = process.platform) {
  const backend = { win32: 'd3d11', darwin: 'metal' }[platform];
  return ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', ...(backend ? [`--use-angle=${backend}`] : [])];
}

/** Buffers put together in memory of their own, so that the result starts on a word boundary. */
function joined(parts) {
  const whole = Buffer.allocUnsafeSlow(parts.reduce((sum, part) => sum + part.length, 0));
  parts.reduce((at, part) => at + part.copy(whole, at), 0);
  return whole;
}

/** Reads the binary messages of one WebSocket client; `onMessage` returns a promise while it cannot take more. */
function readSocket(socket, onMessage, onClose) {
  let buffered = [];
  let size = 0;
  let need = 2;
  let header = null;
  let message = [];
  const take = (count) => {
    const all = buffered.length === 1 ? buffered[0] : Buffer.concat(buffered);
    buffered = all.length > count ? [all.subarray(count)] : [];
    size = all.length - count;
    return all.subarray(0, count);
  };
  const parse = async () => {
    while (size >= need) {
      if (!header) {
        const start = buffered.length === 1 ? buffered[0] : Buffer.concat(buffered);
        buffered = [start];
        const length = start[1] & 127;
        const extra = length === 126 ? 2 : length === 127 ? 8 : 0;
        if (size < 6 + extra) { need = 6 + extra; return; }
        const head = take(6 + extra);
        header = { last: Boolean(head[0] & 128), kind: head[0] & 15, mask: Buffer.from(head.subarray(2 + extra)),
          length: extra === 2 ? head.readUInt16BE(2) : extra === 8 ? Number(head.readBigUInt64BE(2)) : length };
        need = header.length;
        continue;
      }
      const body = joined([take(header.length)]);
      const { mask, kind, last } = header;
      header = null;
      need = 2;
      if (kind === 8) { onClose(); return; }
      if (kind > 2) continue;
      const word = mask.readUInt32LE(0);
      const words = new Uint32Array(body.buffer, body.byteOffset, body.length >> 2);
      for (let index = 0; index < words.length; index += 1) words[index] ^= word;
      for (let index = words.length * 4; index < body.length; index += 1) body[index] ^= mask[index & 3];
      message.push(body);
      if (last) {
        const whole = message.length === 1 ? message[0] : joined(message);
        message = [];
        await onMessage(whole);
      }
    }
  };
  let working = Promise.resolve();
  socket.on('data', (chunk) => {
    buffered.push(chunk);
    size += chunk.length;
    if (size < need) return;
    socket.pause();
    working = working.then(parse).then(() => socket.resume());
  });
  socket.on('error', onClose);
  socket.on('close', onClose);
}

/** Put the changed words of a frame (see `changedWords` in film-compositor.mjs) into `picture`. */
export function applyWords(message, picture) {
  const words = new Uint32Array(message.buffer, message.byteOffset, message.length >> 2);
  for (let read = 0, write = 0; read < words.length;) {
    write += words[read];
    const count = words[read + 1];
    picture.set(words.subarray(read + 2, read + 2 + count), write);
    write += count;
    read += 2 + count;
  }
}

/** Look settings of a definition or build table over its plain background, and that over the neutral ones. */
export function filmLook(film = {}, background = null) {
  const wanted = { ...background, ...film.backdrop };
  return { ...LOOK, ...wanted, glow: wanted.glow === null ? null : { ...LOOK.glow, ...wanted.glow } };
}

/** The frames of a card: the type fades in and grows a little, the line draws itself, and everything holds. */
export function cardFrames(layers, durationMs, size, fps, card = {}) {
  const frames = Math.round((durationMs * fps) / 1000);
  const { delayMs = 150, fadeMs = 700, grow = 0.03 } = card.motion ?? {};
  const camera = { x: size.width / 2, y: size.height / 2, scale: 1 };
  return Array.from({ length: frames }, (_, index) => {
    const ms = (index * 1000) / fps;
    const scale = 1 + grow * (0.5 - Math.cos(Math.PI * Math.min(1, ms / durationMs)) / 2);
    return { camera, layers: layers.map((layer, place) => {
      const share = ease((ms - delayMs - place * 220) / (layer.fill ? 900 : fadeMs));
      return layer.fill ? { alpha: Math.min(1, share * 4), reveal: share, scale } : { alpha: share, scale };
    }) };
  });
}

/** Opens the compositor for one frame size. `clip` and `card` write one file each; `close` ends the browser. */
export async function openFilmRenderer(size) {
  if (size.width % 2 || size.height % 2) throw new Error(`Film frames need an even width and height, not ${size.width}x${size.height}.`);
  // Four points travel together, so a width such as 886 is drawn a little wider and cut to its size when it is written.
  const drawn = { width: 4 * Math.ceil(size.width / 4), height: size.height };
  const token = crypto.randomBytes(12).toString('hex');
  let files = [];
  let onFrame = async () => {};
  let onLost = () => {};
  const server = http.createServer((request, response) => {
    const [, key, name, place] = request.url.split('/');
    const file = key !== token ? null : MODULES.includes(name) ? path.join(LIB, name) : name === 'file' ? files[Number(place)] : null;
    if (key === token && name === 'page') { response.setHeader('content-type', 'text/html'); response.end('<!doctype html><title>film</title>'); return; }
    if (!file) { response.statusCode = 404; response.end(); return; }
    response.setHeader('content-type', name === 'file' ? 'image/png' : 'text/javascript');
    fs.createReadStream(file).on('error', () => response.destroy()).pipe(response);
  });
  server.on('upgrade', (request, socket) => {
    if (request.url !== `/${token}/frames`) { socket.destroy(); return; }
    const accept = crypto.createHash('sha1').update(request.headers['sec-websocket-key'] + SOCKET_KEY).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    readSocket(socket, (frame) => onFrame(frame), () => onLost());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = `127.0.0.1:${server.address().port}/${token}`;
  process.env.PLAYWRIGHT_BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH ?? browsersDir(demoVideoHome());
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ args: graphicsArgs() });
  const close = async () => { await browser.close(); server.closeAllConnections(); server.close(); };
  let page;
  let renderer;
  try {
    page = await browser.newPage();
    await page.goto(`http://${address}/page`);
    renderer = await page.evaluate(async ({ source, socketUrl, frame }) => {
      const { openCompositor } = await import(source);
      window.compositor = await openCompositor({ size: frame, socketUrl });
      return window.compositor.renderer;
    }, { source: `http://${address}/film-compositor.mjs`, socketUrl: `ws://${address}/frames`, frame: drawn });
  } catch (error) {
    await close();
    throw error;
  }

  /** Draw a job into `output`. Key frames at `cuts` let the file be cut there later without a new encode. */
  const write = async (job, output, { crf = 8, preset = 'veryfast', cuts = [] } = {}) => {
    const encoder = spawn(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'yuv420p',
      '-s', `${drawn.width}x${drawn.height}`, '-r', String(job.fps), ...COLOR_ARGS, '-i', '-', '-an',
      ...(drawn.width === size.width ? [] : ['-vf', `crop=${size.width}:${size.height}:0:0`]), '-c:v', 'libx264', '-preset', preset,
      '-crf', String(crf), '-bf', '0', '-g', String(job.fps), ...(cuts.length ? ['-force_key_frames', cutTimes(cuts, job.fps)] : []),
      ...COLOR_ARGS, output], { stdio: ['pipe', 'ignore', 'pipe'] });
    let trouble = '';
    let failure = null;
    let frames = 0;
    encoder.stderr.on('data', (chunk) => { trouble += chunk; });
    encoder.stdin.on('error', (error) => { failure ??= error; });
    const closed = once(encoder, 'close');
    const picture = new Uint32Array((drawn.width * drawn.height * 3) / 8);
    const expected = job.plan ? job.frames : job.frames.length;
    let arrived;
    const all = new Promise((resolve) => { arrived = resolve; });
    onFrame = async (message) => {
      frames += 1;
      applyWords(message, picture);
      if (!failure && !encoder.stdin.write(Buffer.from(picture.slice().buffer))) await Promise.race([once(encoder.stdin, 'drain').catch(() => {}), closed]);
      if (frames === expected) arrived();
    };
    onLost = () => { failure ??= new Error('The browser stopped sending frames.'); arrived(); };
    files = job.files;
    try {
      await page.evaluate((data) => (data.plan ? window.compositor.flight(data) : window.compositor.render(data)), { ...job, files: undefined });
      await all;
    } finally {
      onLost = () => {};
      encoder.stdin.end();
    }
    const [code] = await closed;
    if (failure || code !== 0) throw new Error(`The clip was not written: ${trouble.trim().slice(-400) || failure?.message}`);
    if (frames !== expected) throw new Error(`The clip has ${frames} of ${expected} frames.`);
    return { output, frames, fps: job.fps };
  };
  const addresses = (list) => list.map((_, index) => `http://${address}/file/${index}`);

  return {
    renderer,
    close,
    /** Render a planned take. */
    async clip(take, timeline, film, output, options) {
      const plates = take.plates.map((plate) => path.join(take.directory, plate));
      const { layout } = timeline;
      const { dir, name } = path.parse(output);
      const headline = headlineHtml({ ...layout, output: size });
      const drawn = headline ? await textLayers(browser, headline, size, dir, name) : [];
      const pictures = drawn.map((layer) => layer.file);
      const files = [...plates, ...pictures];
      const urls = addresses(files);
      try {
        return await write({ layout, look: { ...filmLook(film, layout.background), light: timeline.light?.color }, fps: timeline.fps, files,
          plates: urls.slice(0, plates.length), layers: drawn.map(({ file, ...layer }, index) => ({ ...layer, url: urls[plates.length + index], onStage: true })),
          pointer: timeline.pointer.shown ? timeline.pointer.style : null,
          frames: Array.from({ length: timeline.frames }, (_, index) => frameAt(timeline, index)) }, output, options);
      } finally {
        for (const file of pictures) fs.rmSync(file, { force: true });
      }
    },
    /** Render a planned flight scene, or a card of one; `opening` is the picture of the window it starts from. */
    async flight(plan, frames, opening, output, options) {
      const files = opening ? [opening] : [];
      return write({ plan, frames, fps: plan.fps, files, opening: opening ? addresses(files)[0] : null }, output, options);
    },
    /** Render a moving card; the pictures of its text go to `folder`. */
    async card(card, film, { durationMs, fps, folder, name }, output, options) {
      const layers = await textLayers(browser, cardParts(card, size.width, size.height), size, folder, name);
      const pictures = layers.filter((layer) => layer.file).map((layer) => layer.file);
      const urls = addresses(pictures);
      const placed = layers.map(({ file, ...layer }) => (file ? { ...layer, url: urls[pictures.indexOf(file)] } : layer));
      return write({ layout: filmLayout({ film: { ...film, size, bar: null } }, size), look: filmLook({ backdrop: { ...film.backdrop, ...card.backdrop } }),
        fps, files: pictures, pointer: null, layers: placed, frames: cardFrames(layers, durationMs, size, fps, card) }, output, options);
    },
  };
}
