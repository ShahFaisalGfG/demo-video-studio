// Film assembly: a whole video from one table of scenes.
//
// A scene is a recorded clip, a moving card, or a finished video. Each one is drawn once into a near-lossless file and
// kept until something in it changes. The voice sets the lengths: another voice folder gives new lengths from the same
// takes. Neighbours overlap for the length of their transition, and everything is then encoded once, with one sound track.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import ffmpegPath from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';
import { ensureAuthState } from './auth-refresh.mjs';
import { formatSrt } from './captions.mjs';
import { COLOR_ARGS } from './encoder.mjs';
import { captureTake, isFilm, readTake, takeMatches } from './film-capture.mjs';
import { checkClip, checkTimeline } from './film-check.mjs';
import { FILM_FPS } from './film-motion.mjs';
import { MEET_TAIL_MS, checkFlight, partDefinition, planCard, planFlight, readFlight, writeWind } from './film-flight.mjs';
import { cutTimes, openFilmRenderer } from './film-render.mjs';
import { frameAt, scheduleTake } from './film-schedule.mjs';
import { clipNarration, findVoice, mediaMs, readVoice, wordsInPart } from './film-voice.mjs';
import { checkName, concatList, partialPath, withLock } from './media-files.mjs';
import { readDefinition } from './presets.mjs';
import { groupCaptions, readWordsFile, sentenceCaptions, writeChapters, writeWords } from './word-timings.mjs';

const run = promisify(execFile);
const LIB = path.dirname(fileURLToPath(import.meta.url));
const DRAWING = ['film-compositor.mjs', 'film-render.mjs', 'film-cards.mjs', 'cards.mjs'];
const FLYING = ['film-ease.mjs', 'flight-scene.mjs', 'flight-icons.mjs', 'flight-motion.mjs'];
const KEPT = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '8', '-bf', '0', '-pix_fmt', 'yuv420p', ...COLOR_ARGS];
const STILLS = ['.png', '.jpg', '.jpeg', '.webp'];
const SOUNDS_AT_ONCE = 40;
const DRAFT = { fps: 30, quality: { crf: 24, preset: 'veryfast' } };

const digest = (...parts) => {
  const hash = crypto.createHash('sha256');
  for (const part of parts) hash.update(Buffer.isBuffer(part) ? part : JSON.stringify(part) ?? 'none');
  return hash.digest('hex').slice(0, 20);
};
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const merged = (base, own) => ({ ...base, ...Object.fromEntries(Object.entries(own ?? {})
  .map(([key, value]) => [key, isObject(value) && isObject(base?.[key]) ? merged(base[key], value) : value])) });

/** A number of the build table that reaches FFmpeg, checked so that it cannot be anything else. */
function checkNumber(name, value, low, high) {
  if (typeof value !== 'number' || !(value >= low && value <= high)) throw new Error(`The build table needs a number from ${low} to ${high} for "${name}", not ${JSON.stringify(value)}.`);
  return value;
}

/** Read a build table; every path in it is relative to the table's own folder. */
export function readTable(file, options = {}) {
  const table = JSON.parse(fs.readFileSync(file, 'utf8'));
  const base = path.dirname(path.resolve(file));
  const at = (entry) => (entry ? path.resolve(base, entry) : null);
  const size = table.size ?? { width: 2560, height: 1440 };
  const seen = new Set();
  const scenes = (table.scenes ?? []).map((scene, index) => {
    const kinds = ['recording', 'card', 'video', 'flight'].filter((kind) => scene[kind]);
    if (kinds.length !== 1) throw new Error(`Scene ${index + 1} needs one of "recording", "card", "video", or "flight".`);
    const id = scene.id ?? (scene.recording ? path.basename(scene.recording).replace(/\.recording\.json$/, '') : `${kinds[0]}-${index + 1}`);
    // Its take, voice, and drawings are files of that name, and Windows and macOS do not tell "Intro" from "intro".
    if (seen.has(checkName(id, 'scene').toLowerCase())) throw new Error(`Two scenes are named "${id}".`);
    seen.add(id.toLowerCase());
    return { ...scene, id, kind: kinds[0] };
  });
  if (!scenes.length) throw new Error('The build table has no scenes.');
  const draft = options.draft === true;
  const even = (value) => 4 * Math.round(value / 8);
  for (const side of ['width', 'height']) {
    if (checkNumber(`size.${side}`, size[side], 16, 7680) % 2) throw new Error(`The build table needs an even number for "size.${side}", not ${size[side]}.`);
  }
  checkNumber('fps', table.fps ?? FILM_FPS, 1, 120);
  checkNumber('audio.lufs', table.audio?.lufs ?? -14, -70, -5);
  checkNumber('audio.peak', table.audio?.peak ?? -1, -9, 0);
  return { ...table, base, at, scenes, draft, fullSize: size,
    size: draft ? { width: even(size.width), height: even(size.height) } : size,
    fps: draft ? DRAFT.fps : table.fps ?? FILM_FPS,
    quality: draft ? DRAFT.quality : { crf: 16, preset: 'slow', ...table.quality },
    transitionMs: table.transitionMs ?? 250, gapMs: table.gapMs ?? 500,
    takes: at(table.takes ?? 'captures'), work: at(table.work ?? '.film-work'),
    voices: (options.voices?.length ? options.voices.map((folder) => path.resolve(folder)) : [table.voices ?? 'voice'].flat().map(at)),
    output: options.output ? path.resolve(options.output) : at(draft ? (table.output ?? 'output/video.mp4').replace(/(\.\w+)$/, '-draft$1') : table.output ?? 'output/video.mp4') };
}

/** A recording scene's definition with the size and rate of the video and the shared film settings of the table. */
export function sceneDefinition(table, scene) {
  const definition = readDefinition(table.at(scene.recording));
  if (!isFilm(definition)) throw new Error(`${scene.recording} needs "motion": "film" to be built into a video.`);
  const shared = merged(table.film ?? {}, definition.film);
  const film = { ...shared, size: table.size, fullSize: table.fullSize, fps: table.fps, timing: { ...shared.timing, tailMs: scene.tailMs ?? table.gapMs } };
  return { ...definition, film: scene.film ? merged(film, scene.film) : film };
}

/** The take of a definition: the one on disk while it still matches, else a new one, signed in first when it asks for that. */
export async function takeFor(definition, directory, { record = false } = {}) {
  const found = readTake(directory);
  if (found && !record && takeMatches(found, definition)) return { take: found, recorded: false };
  await ensureAuthState(definition);
  return { take: await captureTake(definition, directory), recorded: true };
}

function hasSound(file) {
  return execFileSync(ffprobeStatic.path, ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', file],
    { encoding: 'utf8' }).includes('audio');
}

/** The part of a finished video or still picture a scene shows, and how long it is on screen. */
function videoPart(table, scene) {
  const file = table.at(scene.video);
  if (!fs.existsSync(file)) throw new Error(`Scene ${scene.id}: ${file} does not exist.`);
  if (STILLS.includes(path.extname(file).toLowerCase())) return { file, still: true, durationMs: scene.ms ?? 3000 };
  const whole = mediaMs(file);
  const from = (scene.from ?? 0) * 1000;
  const length = Math.min(whole, (scene.to ?? Infinity) * 1000) - from;
  if (length <= 0) throw new Error(`Scene ${scene.id} asks for a part that ${file} does not have.`);
  // `ms` plays the part faster or slower, so that it fills that time.
  return { file, from, length, durationMs: scene.ms ?? length, stretch: (scene.ms ?? length) / length };
}

/** Where the window of a recorded clip stands on its last picture, for the flight that starts from it. */
function lastWindow({ timeline }) {
  const { camera } = frameAt(timeline, timeline.frames - 1);
  const { window: area, radius, size } = timeline.layout;
  return { x: (area.x - camera.x) * camera.scale + size.width / 2, y: (area.y - camera.y) * camera.scale + size.height / 2,
    width: area.width * camera.scale, height: area.height * camera.scale, radius: radius * camera.scale };
}

/** A flight scene, or with `light` the card of one of its lights. `before` is the planned scene that leads into it. */
function flightScene(table, scene, before, options) {
  const flight = readFlight(table.at(scene.flight));
  const { size, fps } = table;
  if (scene.light) {
    // A card right after its flight goes on from where the camera arrived.
    const after = before?.flight === scene.flight && !before.light ? before.plan : null;
    return { plan: planCard(flight, scene.light, scene.ms ?? 2500, { fps, after, overlapMs: options.overlapMs }), tracks: [] };
  }
  const voices = new Map(flight.parts.map((part) => {
    const file = findVoice(table.voices, part.id);
    return [part.id, file && part.narration ? readVoice(file, clipNarration(partDefinition(flight, part), path.dirname(table.at(scene.flight))).text, options.wordCache) : null];
  }));
  const from = before?.timeline ? before : null;
  const plan = planFlight(flight, voices, { size, fps, opening: from && lastWindow(from), holdMs: options.overlapMs });
  const tracks = plan.voice.filter(({ voice }) => voice).map(({ voice, at }) => ({ file: voice.file, words: voice.words, atMs: at, fromMs: 0,
    durationMs: voice.durationMs, fadeIn: 0.01, fadeOut: 0.03, gainDb: scene.gainDb ?? 0 }));
  if (flight.wind !== false && scene.wind !== false) {
    const file = path.join(table.work, 'wind', `${scene.id}-${digest(plan.flights, plan.ms, fs.readFileSync(path.join(LIB, 'film-flight.mjs'), 'utf8'))}.wav`);
    const ms = plan.ms + (plan.meet ? MEET_TAIL_MS : 0);
    if (!fs.existsSync(file)) writeWind({ ...plan, ms }, file);
    tracks.push({ file, words: null, atMs: 0, fromMs: 0, durationMs: ms, fadeIn: 0.05, fadeOut: 0.3, gainDb: scene.windDb ?? flight.windDb ?? -10 });
  }
  const silent = flight.parts.filter((part) => part.narration && !voices.get(part.id)).map((part) => `part ${part.id} has no voice recording`);
  return { plan, tracks, opening: from?.id ?? null, warnings: [...silent, ...checkFlight(plan)] };
}

/** Sound of a scene: { file, atMs, fromMs, durationMs }, with fades in seconds and a change of loudness in decibels. */
export function extraSounds(table, scene) {
  return (scene.sounds ?? []).map((sound) => {
    const file = table.at(sound.file);
    const fromMs = (sound.from ?? 0) * 1000;
    const durationMs = Math.min(mediaMs(file), (sound.to ?? Infinity) * 1000) - fromMs;
    return { file, fromMs, atMs: sound.atMs ?? 0, durationMs,
      fadeIn: sound.fadeIn ?? 0.02, fadeOut: sound.fadeOut ?? 0.05, gainDb: sound.gainDb ?? 0, words: sound.text ? wordsInPart(file, sound.text, fromMs, durationMs, path.join(table.work, 'words')) : sound.words === false ? null : readWordsFile(file.replace(/\.[^.]+$/, '.words.json')) };
  });
}

/**
 * Plan the whole video: the length and place of every scene in frames, its voice, and its timeline. Scenes overlap by the
 * transition into them. Nothing is drawn, so this also answers what a new voice would change.
 */
export async function planVideo(table, options = {}) {
  const scenes = [];
  const grid = (ms) => Math.round((ms * table.fps) / 1000);
  let pointerFrom;
  for (const [index, scene] of table.scenes.entries()) {
    const overlap = index ? grid(scene.transitionMs ?? table.transitionMs) : 0;
    const next = table.scenes[index + 1];
    const out = next ? grid(next.transitionMs ?? table.transitionMs) : 0;
    const entry = { ...scene, overlap, out, warnings: [], tracks: extraSounds(table, scene) };
    const voiceFile = scene.voice ? table.at(scene.voice) : findVoice(table.voices, scene.id);
    const wordCache = path.join(table.work, 'words');
    const speak = (voice, atMs) => entry.tracks.push({ file: voice.file, words: voice.words, atMs, fromMs: 0, durationMs: voice.durationMs,
      fadeIn: 0.01, fadeOut: 0.03, gainDb: scene.gainDb ?? 0 });
    if (scene.kind === 'flight') {
      const made = flightScene(table, scene, scenes.at(-1), { wordCache, overlapMs: (overlap * 1000) / table.fps });
      entry.tracks.push(...made.tracks);
      entry.warnings.push(...made.warnings ?? []);
      Object.assign(entry, { plan: made.plan, opening: made.opening, frames: grid(made.plan.ms) });
    } else if (scene.kind === 'recording') {
      const definition = sceneDefinition(table, scene);
      const { take, recorded } = await takeFor(definition, path.join(table.takes, scene.id), { record: options.record?.includes(scene.id) });
      const { text } = clipNarration(definition, path.dirname(table.at(scene.recording)));
      const voice = voiceFile && text ? readVoice(voiceFile, text, wordCache) : null;
      if (text && !voice) entry.warnings.push('no voice recording was found; the clip runs silent');
      const timeline = scheduleTake(take, definition, { voice: voice ?? undefined, pointerFrom,
        leadMs: scene.leadMs ?? definition.film.timing.leadMs ?? Math.max(300, (overlap * 1000) / table.fps + 150),
        minFrames: Math.max(overlap + out + 1, grid(scene.minMs ?? 0)) });
      if (timeline.pointer.shown) pointerFrom = timeline.pointer.end;
      if (voice) speak(voice, timeline.voice[0].at);
      Object.assign(entry, { definition, take, recorded, timeline, frames: timeline.frames, problems: checkTimeline(timeline).problems });
      entry.warnings.push(...timeline.warnings, ...entry.problems);
    } else {
      const part = scene.kind === 'video' ? videoPart(table, scene) : { durationMs: scene.ms ?? 2500 };
      const leadMs = scene.leadMs ?? 400;
      const silent = voiceFile && !scene.narration ? { file: voiceFile, durationMs: mediaMs(voiceFile), words: null } : null;
      const voice = voiceFile ? silent ?? readVoice(voiceFile, scene.narration, wordCache) : null;
      if (voice) speak(voice, leadMs);
      if (part.stretch === 1 && scene.sound !== false && hasSound(part.file)) {
        const edge = (frames) => Math.max(0.02, frames / table.fps);
        entry.tracks.push({ file: part.file, atMs: 0, fromMs: part.from, durationMs: part.length, fadeIn: edge(overlap), fadeOut: edge(out), gainDb: scene.gainDb ?? 0,
          words: part.from ? null : readWordsFile(part.file.replace(/\.[^.]+$/, '.words.json')) });
      }
      const spoken = voice ? leadMs + voice.durationMs + table.gapMs : 0;
      Object.assign(entry, { part, frames: grid(Math.max(part.durationMs, scene.minMs ?? 0, spoken)) });
    }
    if (entry.frames < overlap + out + 1) throw new Error(`Scene ${scene.id} is shorter than its transitions.`);
    entry.start = index ? scenes[index - 1].start + scenes[index - 1].frames - overlap : 0;
    scenes.push(entry);
  }
  return { scenes, frames: scenes.at(-1).start + scenes.at(-1).frames, fps: table.fps };
}

/** Draw or fetch the picture of one scene. Returns its file, which has key frames where its transitions begin and end. */
async function drawScene(table, scene, open, before) {
  const cuts = [scene.overlap, scene.frames - scene.out].filter((cut) => cut > 0 && cut < scene.frames);
  const film = scene.kind === 'recording' ? scene.definition.film : merged(table.film ?? {}, scene.film);
  const code = scene.kind === 'video' ? null : [...DRAWING, ...(scene.kind === 'flight' ? FLYING : [])].map((name) => fs.readFileSync(path.join(LIB, name), 'utf8'));
  const content = scene.kind === 'recording'
    ? [scene.take.fingerprint, fs.readFileSync(path.join(scene.take.directory, 'take.json')), film.backdrop, film.bar, scene.timeline.layout, scene.timeline.light,
      scene.timeline.pointer.style, Array.from({ length: scene.frames }, (_, index) => frameAt(scene.timeline, index))]
    : scene.kind === 'flight' ? [{ ...scene.plan, voice: null }, scene.frames, scene.opening ? before.file : null]
      : scene.kind === 'card' ? [scene.card, film.backdrop, scene.frames, scene.card.logo ? fs.readFileSync(table.at(scene.card.logo)) : null]
      : [scene.part, fs.statSync(scene.part.file).mtimeMs, fs.statSync(scene.part.file).size, scene.smooth, scene.frames];
  const key = digest(code, table.size, table.fps, cuts, ...content);
  // A draft and the full size are kept side by side, so going from one to the other draws nothing again.
  const kept = `${scene.id}-${table.size.width}x${table.size.height}-${table.fps}`;
  const folder = path.join(table.work, 'scenes');
  const file = path.join(folder, `${kept}-${key}.mkv`);
  if (fs.existsSync(file)) return { file, drawn: false };
  fs.mkdirSync(folder, { recursive: true });
  const partial = path.join(folder, `partial-${path.basename(file)}`);
  if (scene.kind === 'recording') await (await open()).clip(scene.take, scene.timeline, film, partial, { cuts });
  else if (scene.kind === 'flight') {
    // The window it starts from is the last picture of the clip before it.
    const picture = scene.opening ? path.join(folder, `${scene.id}-opening.png`) : null;
    if (picture) await run(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-sseof', '-0.5', '-i', before.file, '-update', '1', '-vf', 'scale=in_color_matrix=bt709:in_range=tv:out_range=pc,format=rgb24', picture]);
    await (await open()).flight({ ...scene.plan, voice: null }, scene.frames, picture, partial, { cuts });
    if (picture) fs.rmSync(picture, { force: true });
  } else if (scene.kind === 'card') {
    const card = scene.card.logo ? { ...scene.card, logo: table.at(scene.card.logo) } : scene.card;
    await (await open()).card(card, film, { durationMs: (scene.frames * 1000) / table.fps, fps: table.fps, folder, name: scene.id }, partial, { cuts });
  } else {
    const { width, height } = table.size;
    const { part } = scene;
    // Without a pattern type, a "%" in the path of a picture is read as the place of a number.
    const input = part.still ? ['-f', 'image2', '-pattern_type', 'none', '-loop', '1', '-framerate', String(table.fps), '-i', part.file]
      : ['-ss', (part.from / 1000).toFixed(6), '-t', (part.length / 1000).toFixed(6), '-i', part.file];
    // Slowed pictures repeat frames; `smooth` draws the frames in between instead.
    const pace = part.still ? '' : `setpts=${part.stretch.toFixed(6)}*(PTS-STARTPTS),${scene.smooth ? `minterpolate=fps=${table.fps}:mi_mode=mci:mc_mode=aobmc:vsbmc=1` : `fps=${table.fps}`},`;
    await run(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', ...input, '-an', '-vf',
      `${pace}scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos:out_color_matrix=bt709:out_range=tv,`
      + `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,tpad=stop_mode=clone:stop=-1`, '-frames:v', String(scene.frames),
      ...KEPT, '-g', String(table.fps), '-force_key_frames', cutTimes(cuts, table.fps) || '0', partial]);
  }
  for (const old of fs.readdirSync(folder)) {
    // Drawings of earlier versions carry no size in their name.
    const [, name] = /^(.+)-[\da-f]{20}\.(?:mkv|check\.json)$/.exec(old) ?? [];
    if (name === kept || name === scene.id) fs.rmSync(path.join(folder, old));
  }
  fs.renameSync(partial, file);
  return { file, drawn: true };
}

/** The motion check of a drawn clip. Its result is kept beside the clip, so a fault is told again until it is gone. */
async function checkDrawn(scene) {
  const file = scene.file.replace(/\.mkv$/, '.check.json');
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const { problems, numbers } = await checkClip(scene.file, scene.timeline);
  fs.writeFileSync(file, `${JSON.stringify({ problems, numbers })}\n`);
  return { problems, numbers };
}

/** Cut a scene at its transitions without a new encode: [head, body, tail], null where there is none. */
async function cutScene(scene, file, folder, fps) {
  const cuts = [scene.overlap, scene.frames - scene.out].filter((cut) => cut > 0 && cut < scene.frames);
  if (!cuts.length) return { head: null, body: file, tail: null };
  await run(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-i', file, '-map', '0:v:0', '-c', 'copy', '-f', 'segment',
    '-segment_times', cutTimes(cuts, fps), '-reset_timestamps', '1', `${scene.id}-%d.mkv`], { cwd: folder });
  const parts = [...cuts, null].map((_, index) => path.join(folder, `${scene.id}-${index}.mkv`));
  return { head: scene.overlap ? parts.shift() : null, body: parts.shift(), tail: scene.out ? parts.shift() : null };
}

async function countFrames(file) {
  const { stdout } = await run(ffprobeStatic.path, ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets',
    '-of', 'csv=p=0', file]);
  return Number(stdout.trim());
}

/** Loudness of the used part of a sound in LUFS, or null for silence. */
async function loudness({ file, fromMs, durationMs }) {
  const { stderr } = await run(ffmpegPath, ['-hide_banner', '-ss', String(fromMs / 1000), '-t', String(durationMs / 1000), '-i', file, '-map', '0:a:0', '-af', 'ebur128', '-f', 'null', '-'], { maxBuffer: 1 << 28 });
  const value = Number(stderr.slice(stderr.lastIndexOf('Summary:')).match(/I:\s+(-?[\d.]+) LUFS/)?.[1]);
  return Number.isFinite(value) && value > -69 ? value : null;
}

/** Put sounds on one track of `seconds`, each at its place and equally loud. */
async function mixTracks(tracks, seconds, output) {
  const chains = await Promise.all(tracks.map(async (track, index) => {
    const level = await loudness(track);
    const gain = (level === null ? 0 : -18 - level) + track.gainDb;
    const [from, length] = [track.fromMs / 1000, track.durationMs / 1000];
    return `[${index}:a:0]atrim=${from.toFixed(4)}:${(from + length).toFixed(4)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,`
      + `volume=${gain.toFixed(2)}dB,afade=t=in:d=${track.fadeIn.toFixed(3)},afade=t=out:st=${Math.max(0, length - track.fadeOut).toFixed(3)}:d=${track.fadeOut.toFixed(3)},`
      + `adelay=${Math.round(track.atMs)}:all=1[v${index}]`;
  }));
  const mix = `${chains.join(';')};${tracks.map((_, index) => `[v${index}]`).join('')}amix=inputs=${tracks.length}:normalize=0:duration=longest,`
    + `apad=whole_dur=${seconds.toFixed(3)},atrim=0:${seconds.toFixed(3)}`;
  const inputs = tracks.flatMap((track) => ['-i', track.file]);
  await run(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', ...inputs, '-filter_complex', `${mix}[a]`, '-map', '[a]', '-c:a', 'pcm_f32le', output], { maxBuffer: 1 << 28 });
}

/** One sound track for the whole video: every sound at its place and equally loud, then the whole to its target. */
export async function mixSound(table, plan, output) {
  const tracks = plan.scenes.flatMap((scene) => scene.tracks.map((track) => ({ ...track, atMs: (scene.start * 1000) / plan.fps + track.atMs })));
  const seconds = plan.frames / plan.fps;
  const target = { lufs: -14, peak: -1, ...table.audio };
  if (!tracks.length) return null;
  // Windows takes no command longer than 32,767 characters, so many sounds are mixed in groups first.
  const groups = [];
  for (let first = 0; first < tracks.length; first += SOUNDS_AT_ONCE) {
    groups.push(`${output}.${groups.length}.wav`);
    await mixTracks(tracks.slice(first, first + SOUNDS_AT_ONCE), seconds, groups.at(-1));
  }
  const raw = `${output}.mix.wav`;
  if (groups.length === 1) fs.renameSync(groups[0], raw);
  else {
    await run(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', ...groups.flatMap((file) => ['-i', file]), '-filter_complex',
      `amix=inputs=${groups.length}:normalize=0:duration=longest[a]`, '-map', '[a]', '-c:a', 'pcm_f32le', raw]);
    for (const file of groups) fs.rmSync(file, { force: true });
  }
  const aim = `loudnorm=I=${target.lufs}:TP=${target.peak}:LRA=11`;
  const { stderr } = await run(ffmpegPath, ['-hide_banner', '-i', raw, '-af', `${aim}:print_format=json`, '-f', 'null', '-'], { maxBuffer: 1 << 28 });
  const found = JSON.parse(stderr.slice(stderr.lastIndexOf('{'), stderr.lastIndexOf('}') + 1));
  // Silence has no loudness to bring to a target.
  const level = Number.isFinite(Number(found.input_i)) && Number.isFinite(Number(found.target_offset))
    ? `${aim}:measured_I=${found.input_i}:measured_TP=${found.input_tp}:measured_LRA=${found.input_lra}:measured_thresh=${found.input_thresh}:offset=${found.target_offset}:linear=true,` : '';
  await run(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-i', raw, '-af', `${level}aresample=48000`, '-c:a', 'pcm_s24le', output]);
  fs.rmSync(raw, { force: true });
  return output;
}

/** The words and the captions of a planned video, from the words of every voice, in seconds of the video. */
export function captionCues(table, plan) {
  const at = (scene) => scene.start / plan.fps;
  const spoken = plan.scenes.flatMap((scene) => scene.tracks.filter((track) => track.words).map((track) => track.words.map((word) => {
    const from = at(scene) + (track.atMs - track.fromMs) / 1000;
    return { text: word.text, start: Number((from + word.start).toFixed(3)), end: Number((from + word.end).toFixed(3)) };
  }).filter((word) => word.start >= at(scene) + track.atMs / 1000 - 0.05 && word.end <= at(scene) + (track.atMs + track.durationMs) / 1000 + 0.05)))
    .filter((words) => words.length).sort((a, b) => a[0].start - b[0].start);
  const { style, ...limits } = table.captions || {};
  const cues = spoken.flatMap((voice) => (style === 'sentences' ? sentenceCaptions : groupCaptions)(voice, limits));
  // Words of neighbours can meet inside a transition; a cue never starts before the one before it ends.
  cues.forEach((cue, index) => { if (index) cue.start = Math.max(cue.start, cues[index - 1].end); });
  return { words: spoken.flat(), cues: cues.filter((cue) => cue.end > cue.start) };
}

/** Captions, word times, and chapters beside the video. */
function writeText(table, plan) {
  const { words, cues } = captionCues(table, plan);
  const captions = table.output.replace(/\.\w+$/, '.srt');
  if (table.captions !== false && words.length) {
    fs.writeFileSync(captions, formatSrt(cues));
    writeWords(captions, words);
  }
  const chapters = plan.scenes.filter((scene) => scene.chapter).map((scene) => ({ start: Number((scene.start / plan.fps).toFixed(3)), title: scene.chapter }));
  writeChapters(captions, chapters);
  return { captions: words.length ? captions : null, words: words.length, chapters: chapters.length };
}

/**
 * Build the video of a table. `options.only` draws and checks some scenes without joining them. Returns the plan with
 * the file and the checks of every scene; what the motion check found is in the `problems` of a scene.
 */
export function buildVideo(table, options = {}) {
  return withLock(path.join(table.work, 'build.lock'), table.work, () => build(table, options));
}

async function build(table, options) {
  const folder = path.join(table.work, 'scenes');
  for (const name of fs.existsSync(folder) ? fs.readdirSync(folder) : []) if (name.startsWith('partial-')) fs.rmSync(path.join(folder, name), { force: true });
  const say = options.log ?? console.log;
  const plan = await planVideo(table, options);
  const chosen = options.only?.length ? plan.scenes.filter((scene) => options.only.includes(scene.id)) : plan.scenes;
  if (options.only?.length && chosen.length !== options.only.length) throw new Error('A scene named with --only is not in the table.');
  let renderer = null;
  const open = async () => {
    renderer ??= await openFilmRenderer(table.size);
    return renderer;
  };
  try {
    for (const [index, scene] of chosen.entries()) {
      const started = Date.now();
      const before = plan.scenes[plan.scenes.indexOf(scene) - 1];
      if (scene.opening && !before.file) Object.assign(before, await drawScene(table, before, open));
      Object.assign(scene, await drawScene(table, scene, open, before));
      if (scene.kind === 'recording' && options.check !== false) {
        const { problems, numbers } = await checkDrawn(scene);
        scene.checked = numbers;
        scene.problems.push(...problems);
        scene.warnings.push(...problems);
      }
      say(`[film] ${index + 1}/${chosen.length} ${scene.id}: ${(scene.frames / plan.fps).toFixed(1)} s, `
        + `${scene.drawn ? `drawn in ${((Date.now() - started) / 1000).toFixed(0)} s` : 'unchanged'}${scene.warnings.length ? `; ${scene.warnings.join('; ')}` : ''}`);
    }
  } finally {
    await renderer?.close();
  }
  if (options.only?.length) return { ...plan, scenes: chosen, output: null };

  const parts = path.join(table.work, 'parts');
  fs.rmSync(parts, { recursive: true, force: true });
  fs.mkdirSync(parts, { recursive: true });
  const list = [];
  let before = null;
  for (const scene of plan.scenes) {
    const cut = await cutScene(scene, scene.file, parts, plan.fps);
    if (scene.overlap) {
      const joint = path.join(parts, `into-${scene.id}.mkv`);
      await run(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-i', before.tail, '-i', cut.head, '-filter_complex',
        `[0:v]settb=AVTB,fps=${plan.fps}[a];[1:v]settb=AVTB,fps=${plan.fps}[b];[a][b]xfade=transition=fade:duration=${(scene.overlap / plan.fps).toFixed(6)}:offset=0[v]`,
        '-map', '[v]', '-frames:v', String(scene.overlap), ...KEPT, joint]);
      list.push(joint);
    }
    list.push(cut.body);
    before = cut;
  }
  const listFile = path.join(parts, 'list.txt');
  fs.writeFileSync(listFile, concatList(list));
  fs.mkdirSync(path.dirname(table.output), { recursive: true });
  const sound = await mixSound(table, plan, path.join(parts, 'sound.wav'));
  say('[film] joining the scenes and encoding the video once ...');
  const partial = partialPath(table.output);
  await run(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, ...(sound ? ['-i', sound] : []),
    '-map', '0:v:0', ...(sound ? ['-map', '1:a:0'] : []), '-vf', `settb=1/${plan.fps},setpts=N,fps=${plan.fps}`, '-fps_mode', 'passthrough', '-c:v', 'libx264',
    '-preset', table.quality.preset, '-crf', String(table.quality.crf), '-g', String(plan.fps * 2), '-pix_fmt', 'yuv420p', ...COLOR_ARGS,
    ...(sound ? ['-c:a', 'aac', '-b:a', table.audio?.bitrate ?? '320k', '-ar', '48000'] : []), '-movflags', '+faststart', partial], { maxBuffer: 1 << 28 });
  const frames = await countFrames(partial);
  if (frames !== plan.frames) throw new Error(`The video has ${frames} frames, the plan ${plan.frames}; ${partial} was left for a look.`);
  fs.rmSync(table.output, { force: true });
  fs.renameSync(partial, table.output);
  fs.rmSync(parts, { recursive: true, force: true });
  return { ...plan, output: table.output, ...writeText(table, plan) };
}
