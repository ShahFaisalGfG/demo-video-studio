// The voice of a film clip: one recording for a whole scene, and the time of every word in it.
//
// A draft voice is made here from the narration and saves its word times beside it, as <scene>.words.json. A recording
// from anywhere else gets its word times from speech alignment against the same narration, so the cues land on the words
// as they are spoken in that recording.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import ffmpegPath from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';
import { alignEnvironment, ensureAlignEnv } from './align-venv.mjs';
import { formatSrt } from './captions.mjs';
import { throughPartialSync } from './media-files.mjs';
import { prepareNarration } from './narration-text.mjs';
import { synthesize, voiceLabel } from './synthesize.mjs';
import { splitWords } from './text-words.mjs';
import { alignWords, readWordsFile } from './word-timings.mjs';

const AUDIO = ['.wav', '.flac', '.mp3', '.m4a', '.aac', '.ogg'];

/** Length of a media file in milliseconds. */
export function mediaMs(file) {
  const seconds = Number(execFileSync(ffprobeStatic.path, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
    { encoding: 'utf8' }).trim());
  if (!Number.isFinite(seconds)) throw new Error(`${file} has no length; is it a sound or video file?`);
  return seconds * 1000;
}

/** The words a clip says, as they are written, and as the voice reads them. */
export function clipNarration(definition, baseDir) {
  const lines = definition.steps.filter((step) => step.narration)
    .map((step) => ({ written: step.narration.trim(), said: (step.spokenNarration ?? step.narration).trim() }));
  const config = definition.narrationConfig ?? {};
  return { text: lines.map((line) => line.written).join(' '),
    spoken: prepareNarration(lines.map((line) => line.written).join(' '), config, baseDir, lines.map((line) => line.said).join(' ')).spokenText };
}

/** The recording of a scene in the first of `folders` that has one; null when none has. */
export function findVoice(folders, id) {
  for (const folder of folders) {
    const file = AUDIO.map((extension) => path.join(folder, id + extension)).find((candidate) => fs.existsSync(candidate));
    if (file) return file;
  }
  return null;
}

const wordsBeside = (file) => file.replace(/\.[^.]+$/, '.words.json');
const soundOf = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** What is saved beside a recording, or null when it was saved for another one. Files that name no sound are taken as they are. */
export function savedFor(file) {
  const beside = wordsBeside(file);
  if (!fs.existsSync(beside)) return null;
  const saved = JSON.parse(fs.readFileSync(beside, 'utf8'));
  return saved.sound && saved.sound !== soundOf(file) ? null : saved;
}

const fingerprint = (...parts) => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 20);

/**
 * Lengthen the pause after every sentence of a recording to `pauseMs`, in the quietest place between its words. Returns
 * the words with their new times; a pause that is long enough already stays.
 */
export function spaceSentences(file, words, pauseMs) {
  const rate = 24_000;
  const raw = execFileSync(ffmpegPath, ['-loglevel', 'error', '-i', file, '-ac', '1', '-ar', String(rate), '-f', 's16le', 'pipe:1'], { maxBuffer: 1 << 28 });
  const sound = new Int16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
  const step = rate / 200;
  const level = (at) => sound.subarray(at, at + step).reduce((sum, value) => sum + Math.abs(value), 0);
  const pieces = [];
  let from = 0;
  let added = 0;
  const spaced = words.map((word, index) => {
    const moved = { ...word, start: Number((word.start + added).toFixed(3)), end: Number((word.end + added).toFixed(3)) };
    const next = words[index + 1];
    const missing = next && /[.!?]["')\]]*$/.test(word.text) ? pauseMs / 1000 - Math.max(0, next.start - word.end) : 0;
    if (missing <= 0) return moved;
    const last = Math.min(sound.length - step, Math.round((next.start + 0.02) * rate));
    let quiet = Math.max(from, Math.round((word.end - 0.06) * rate));
    for (let at = quiet; at <= last; at += step) if (level(at) < level(quiet)) quiet = at;
    pieces.push(sound.subarray(from, quiet), new Int16Array(Math.round(missing * rate)));
    from = quiet;
    added += missing;
    return moved;
  });
  if (!added) return words;
  pieces.push(sound.subarray(from));
  const joined = Buffer.concat(pieces.map((piece) => Buffer.from(piece.buffer, piece.byteOffset, piece.byteLength)));
  execFileSync(ffmpegPath, ['-loglevel', 'error', '-y', '-f', 's16le', '-ar', String(rate), '-ac', '1', '-i', 'pipe:0', file], { input: joined });
  return spaced;
}

/** Speak a clip's narration into `<folder>/<id>.wav`; a voice that already says these words this way is kept. */
export async function speakClip(definition, id, folder, baseDir) {
  const config = definition.narrationConfig ?? {};
  const { text, spoken } = clipNarration(definition, baseDir);
  const file = path.join(folder, `${id}.wav`);
  const made = fingerprint(spoken, config);
  if (fs.existsSync(file) && savedFor(file)?.made === made) return { file, kept: true };
  fs.mkdirSync(folder, { recursive: true });
  const { engine, words } = await synthesize(spoken, file, config);
  const aligned = alignWords(text, words);
  const timed = aligned && config.sentencePauseMs ? spaceSentences(file, aligned, config.sentencePauseMs) : aligned;
  fs.writeFileSync(wordsBeside(file), `${JSON.stringify({ version: 1, made, sound: soundOf(file), voice: `${engine}/${voiceLabel(engine, config)}`, words: timed ?? undefined }, null, 1)}\n`);
  return { file, kept: false };
}

/** Word times of a recording from speech alignment, kept in `cacheDir` until the recording or the text changes. */
function alignVoice(file, text, durationMs, cacheDir) {
  const key = fingerprint(soundOf(file), text);
  const output = path.join(cacheDir, `${key}.srt`);
  const words = path.join(cacheDir, `${key}.words.json`);
  if (!fs.existsSync(words)) {
    fs.mkdirSync(cacheDir, { recursive: true });
    const source = path.join(cacheDir, `${key}.source.srt`);
    fs.writeFileSync(source, formatSrt([{ start: 0, end: durationMs / 1000, text }]));
    execFileSync(ensureAlignEnv().pythonBin, [path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'align-subtitles.py'),
      file, output, '--source-srt', source], { stdio: 'inherit', env: alignEnvironment() });
  }
  return readWordsFile(words);
}

/** Word times of the part of a sound or video from `fromMs` on that says `text`, counted from the start of the file. */
export function wordsInPart(file, text, fromMs, durationMs, cacheDir) {
  return readVoice(partOf(file, fromMs, durationMs, cacheDir), text, cacheDir).words.map((word) => ({ ...word, start: word.start + fromMs / 1000, end: word.end + fromMs / 1000 }));
}

/** One part of a recording as a file of its own, cut once. */
export function partOf(file, fromMs, durationMs, cacheDir) {
  const part = path.join(cacheDir, `${fingerprint(path.resolve(file), fs.statSync(file).mtimeMs, fromMs, durationMs)}.part.wav`);
  if (!fs.existsSync(part)) {
    throughPartialSync(part, (partial) => execFileSync(ffmpegPath, ['-loglevel', 'error', '-y', '-ss', String(fromMs / 1000), '-t', String(durationMs / 1000), '-i', file,
      '-vn', '-ac', '1', '-ar', '24000', partial]));
  }
  return part;
}

/** Length and word times of a recording that says `text`. */
export function readVoice(file, text, cacheDir) {
  const durationMs = mediaMs(file);
  const said = splitWords(text);
  const saved = savedFor(file)?.words;
  const words = saved?.length ? saved : alignVoice(file, text, durationMs, cacheDir);
  // Times saved for an older text still help: the words both have in common keep theirs.
  const timed = words.length === said.length && words.every((word, index) => word.text === said[index]) ? words : alignWords(text, words);
  return { file, durationMs, words: timed };
}
