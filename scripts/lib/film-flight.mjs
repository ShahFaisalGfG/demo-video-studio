// Plans a flight scene: a camera that flies from light to light through a dark space. Every light opens into its symbol
// and its name, and its steps draw themselves on the words that name them. The words, names, colors, and order come from
// a definition file, and the voice sets every time. flight-scene.mjs draws the plan; the wind of the flights is made here.

import fs from 'node:fs';
import path from 'node:path';
import { ICONS } from './flight-icons.mjs';
import { cameraAt, eyeOf, placeLights, zoomOf } from './flight-motion.mjs';
import { seededRandom } from './human-cursor.mjs';
import { phraseTime } from './film-schedule.mjs';
import { checkName, throughPartialSync } from './media-files.mjs';

const COLORS = { space: '#0c1838', edge: '#02040b', line: '#e9b44c', text: '#fbeccb', name: '#e2b23c', dust: '#9db8ff' };
const TIMES = { leadMs: 1300, flightMs: 1700, voiceMs: 1150, restMs: 850, readMs: 950, stepMs: 850, pullMs: 2700, tailMs: 700, meetMs: 1500 };
/** How long a flight whose lines met in one light goes on under the scene after it, for its light and its wind. */
export const MEET_TAIL_MS = 1450;
const LIGHT = '#ffd88a';

const channels = (color) => {
  const hex = /^#([\da-f]{6})$/i.exec(color)?.[1];
  if (!hex) throw new Error(`A flight scene needs colors such as "#e9b44c", not ${JSON.stringify(color)}.`);
  return [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);
};

/** Read and check a flight definition: { font, colors, lights: [{ id, name, symbol, color, steps }], parts, wind }. */
export function readFlight(file) {
  const found = JSON.parse(fs.readFileSync(file, 'utf8'));
  const fail = (message) => { throw new Error(`${path.basename(file)}: ${message}`); };
  if (!found.lights?.length || !found.parts?.length) fail('a flight needs "lights" and "parts".');
  const known = (name) => { if (!ICONS[name]) fail(`there is no icon "${name}". Choose one of ${Object.keys(ICONS).join(', ')}.`); };
  for (const light of found.lights) {
    known(light.symbol);
    if (!light.steps?.length || light.steps.length > 5) fail(`the light "${light.id}" needs one to five steps.`);
    for (const step of light.steps) known(step.icon);
  }
  const parts = new Set();
  for (const part of found.parts) {
    // The name of a part is the name of its voice file.
    if (parts.has(checkName(part.id, 'part').toLowerCase())) fail(`two parts are named "${part.id}".`);
    parts.add(part.id.toLowerCase());
    if (!['gather', 'circle'].includes(part.show) && !found.lights.some((light) => light.id === part.show)) fail(`part ${part.id} shows "${part.show}", which is neither a light, "gather", nor "circle".`);
  }
  return { ...found, name: path.basename(file).replace(/\.flight\.json$/, '') };
}

/** The narration of one part in the form of a recording definition, for the voice tools. */
export const partDefinition = (flight, part) => ({ steps: [{ narration: part.narration, spokenNarration: part.spokenNarration }], narrationConfig: { ...flight.narrationConfig, ...part.narrationConfig } });

const lookOf = (flight, fps) => ({ fps, font: flight.font ?? 'Georgia, serif', weight: flight.weight ?? 400, seed: flight.seed ?? 5, bloom: flight.bloom,
  colors: Object.fromEntries(Object.entries({ ...COLORS, ...flight.colors }).map(([name, color]) => [name, channels(color)])),
  lights: flight.lights.map((light) => ({ name: light.name, symbol: light.symbol, color: channels(light.color ?? LIGHT), steps: light.steps.map(({ text, icon }) => ({ text, icon })) })) });

/**
 * Plan a flight from the voices of its parts, `voices.get(id)` = { durationMs, words }. `opening` is where the window it
 * starts from stands on the picture: { x, y, width, height, radius } in pixels of `size`. The camera stands for `holdMs`,
 * so that a clip dissolving into the window shows it once, not twice. Times are milliseconds.
 */
export function planFlight(flight, voices, { size, fps, opening = null, holdMs = 0 }) {
  const times = { ...TIMES, ...flight.timing };
  const plan = { ...lookOf(flight, fps), stops: [], shots: [], voice: [], flights: [], window: null, arrive: null, circle: null, meet: null, ms: 0 };
  const spoken = (part) => {
    const voice = voices.get(part.id);
    const words = voice?.words ?? [];
    const length = words.length ? words.at(-1).end * 1000 : voice?.durationMs ?? 2000;
    const at = (phrase, name) => {
      if (!phrase || !words.length) return null;
      const found = phraseTime(phrase, words);
      if (found === null) throw new Error(`Part ${part.id}: the ${name} ${JSON.stringify(phrase)} is not in its narration.`);
      return found;
    };
    return { voice, length, at };
  };
  const fly = (shot, at, ms) => { plan.shots.push({ ...shot, at, ms }); if (ms) plan.flights.push({ at, ms }); };
  let free = 0;
  for (const part of flight.parts) {
    const { voice, length, at } = spoken(part);
    const say = (from) => { plan.voice.push({ id: part.id, at: from, voice }); return from; };
    if (part.show === 'gather') {
      if (opening) {
        const distance = 6;
        plan.window = { area: opening, height: (distance * size.height) / zoomOf(size), holdMs, turnAt: holdMs + times.pullMs * 0.42, turnMs: times.pullMs * 0.5 };
        fly({ kind: 'window', distance }, 0, 0);
        fly({ kind: 'wide' }, holdMs, times.pullMs);
      } else fly({ kind: 'wide' }, 0, 0);
      const from = say(times.leadMs);
      const first = Math.max(from + (at(part.at, 'phrase') ?? length * 0.45), opening ? holdMs + times.pullMs * 0.62 : 0);
      plan.arrive = flight.lights.map((_, index) => first - 500 + index * 170);
      free = Math.max(from + length + 250, plan.arrive.at(-1) + 1250);
      continue;
    }
    if (part.show === 'circle') {
      fly({ kind: 'wide' }, free, times.flightMs + 300);
      const from = say(free + times.voiceMs - 250);
      const land = free + times.flightMs + 300;
      plan.circle = { joinAt: land - 900, at: Math.max(land - 350, from + (at(part.run, 'phrase') ?? 1400)), ms: 1900 };
      if (part.meet) {
        // The lines run together into the light in the middle, which is brightest once the last word is spoken.
        const meet = Math.max(plan.circle.at + plan.circle.ms * 0.86, from + at(part.meet, 'phrase'), from + length + 100 - times.meetMs);
        fly({ kind: 'middle' }, meet, times.meetMs);
        plan.meet = { at: meet, ms: times.meetMs };
        plan.ms = meet + times.meetMs;
        continue;
      }
      const target = flight.lights.findIndex((light) => light.id === (part.to ?? flight.lights[0].id));
      const dive = Math.max(plan.circle.at + plan.circle.ms * 0.86, from + (at(part.dive, 'phrase') ?? length * 0.7));
      fly({ kind: 'light', light: target }, dive, times.flightMs + 250);
      plan.ms = Math.max(dive + times.flightMs + 250 + times.tailMs, from + length + times.tailMs);
      continue;
    }
    const light = flight.lights.findIndex((item) => item.id === part.show);
    const way = plan.shots.length ? times.flightMs : 0;
    fly({ kind: 'light', light }, free, way);
    const from = say(free + (way ? times.voiceMs : 700));
    const open = Math.max(free + way * 0.72, from + (at(part.at, 'phrase') ?? 0));
    const lands = [];
    flight.lights[light].steps.forEach((step, index) => {
      const phrase = part.steps?.[index];
      const wanted = phrase ? from + at(phrase, 'phrase of a step') : from + length + times.restMs * 0.55;
      lands.push(Math.max(wanted, index ? lands[index - 1] + 420 : open + 500));
    });
    plan.stops.push({ light, open, lands, flight: { at: free, ms: way } });
    free = Math.max(from + length + 300, lands.at(-1) + times.readMs);
    plan.ms = free + times.tailMs;
  }
  return plan;
}

/**
 * The chapter card of one light: its picture from the flight with every step lit. `after` is the plan of the flight when
 * the camera has just arrived at this light; the card then goes on from `overlapMs` before its end.
 */
export function planCard(flight, id, ms, { fps, after = null, overlapMs = 0 }) {
  const light = flight.lights.findIndex((item) => item.id === id);
  if (light < 0) throw new Error(`The flight has no light "${id}".`);
  if (after?.shots.at(-1).light === light) {
    const startMs = after.ms - overlapMs;
    return { ...after, startMs, ms, voice: [], flights: [], run: { at: startMs + ms * 0.2, ms: ms * 0.68 } };
  }
  const far = -60_000;
  const wait = 20_000;
  return { ...lookOf(flight, fps), startMs: wait, ms, voice: [], flights: [], window: null, arrive: null, circle: null,
    stops: flight.lights.map((item, index) => ({ light: index, open: far, lands: item.steps.map(() => far), flight: { at: far - 10_000, ms: 1000 } })),
    shots: [{ kind: 'light', light, at: wait - 400, ms: 0 }], run: { at: wait + ms * 0.12, ms: ms * 0.72 } };
}

/** What a plan does that a viewer would feel as a fault: a rest, a jump of the camera, or a step that misses its word. */
export function checkFlight(plan) {
  const problems = [];
  const places = placeLights(plan.lights);
  const step = 1000 / plan.fps;
  let before = null;
  for (let ms = 0; ms < plan.ms; ms += step) {
    const eye = eyeOf(cameraAt(plan, places, ms + (plan.startMs ?? 0)));
    const speed = before ? eye.at.map((value, axis) => (value - before.at[axis]) / step) : null;
    const size = speed ? Math.hypot(...speed) : 0;
    // A flight that starts from a window sets off softly.
    if (speed && size < 1e-5 && ms > (plan.window ? plan.window.holdMs + 300 : 0)) problems.push(`the camera rests at ${(ms / 1000).toFixed(1)} s`);
    if (speed && before.speed) {
      const change = Math.hypot(...speed.map((value, axis) => value - before.speed[axis]));
      if (change > 0.004 * (1 + size * 12)) problems.push(`the camera jumps at ${(ms / 1000).toFixed(1)} s`);
    }
    before = { at: eye.at, speed };
  }
  return problems.slice(0, 5);
}

/**
 * A soft wind for every flight as a stereo WAV of the whole scene: noise through a filter that opens and closes with the
 * speed of the camera and passes from one side to the other.
 */
export function writeWind(plan, file, seed = 7) {
  const rate = 48_000;
  const count = Math.round((plan.ms / 1000) * rate);
  const sound = new Float32Array(count * 2);
  const random = seededRandom(seed);
  plan.flights.forEach(({ at, ms: flown }, index) => {
    // The last flight of a close in one light is heard until the scene after it has opened.
    const ms = plan.meet?.at === at ? flown + 950 : flown;
    const first = Math.max(0, Math.round(((at - 250) / 1000) * rate));
    const length = Math.round(((ms + 950) / 1000) * rate);
    const side = index % 2 ? -1 : 1;
    const state = Array.from({ length: 2 }, () => ({ pink: [0, 0, 0], low: 0, band: 0, under: 0 }));
    for (let n = 0; n < length && first + n < count; n += 1) {
      const t = n / length;
      const swell = t < 0.46 ? Math.sin((Math.PI / 2) * (t / 0.46)) ** 2.4 : Math.cos((Math.PI / 2) * ((t - 0.46) / 0.54)) ** 1.7;
      const cut = 170 + 900 * swell ** 1.4 + 60 * Math.sin(t * 19 + index);
      const f = 2 * Math.sin((Math.PI * cut) / rate);
      const pan = 0.5 + 0.34 * side * Math.cos(Math.PI * t);
      state.forEach((one, channel) => {
        const white = random() * 2 - 1;
        one.pink[0] = 0.99765 * one.pink[0] + white * 0.099;
        one.pink[1] = 0.963 * one.pink[1] + white * 0.2965;
        one.pink[2] = 0.57 * one.pink[2] + white * 1.0527;
        const noise = one.pink[0] + one.pink[1] + one.pink[2] + white * 0.1848;
        one.low += f * one.band;
        one.band += f * (noise * 0.16 - one.low - 0.75 * one.band);
        one.under += 0.006 * (noise * 0.16 - one.under);
        sound[(first + n) * 2 + channel] += (one.band * 0.8 + one.under * 2.2) * swell * Math.sqrt(channel ? pan : 1 - pan);
      });
    }
  });
  const peak = sound.reduce((most, value) => Math.max(most, Math.abs(value)), 1e-6);
  const data = Buffer.alloc(44 + sound.length * 2);
  data.write('RIFF', 0); data.writeUInt32LE(36 + sound.length * 2, 4); data.write('WAVEfmt ', 8); data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20); data.writeUInt16LE(2, 22); data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate * 4, 28); data.writeUInt16LE(4, 32); data.writeUInt16LE(16, 34);
  data.write('data', 36); data.writeUInt32LE(sound.length * 2, 40);
  for (let index = 0; index < sound.length; index += 1) data.writeInt16LE(Math.round((sound[index] / peak) * 0.8 * 32767), 44 + index * 2);
  throughPartialSync(file, (partial) => fs.writeFileSync(partial, data));
  return file;
}
