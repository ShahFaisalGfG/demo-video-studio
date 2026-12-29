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
import ffprobeStatic from 'ffprobe-static';
import { alignEnvironment, ensureAlignEnv } from './align-venv.mjs';
import { formatSrt } from './captions.mjs';
import { prepareNarration } from './narration-text.mjs';
import { synthesize, voiceLabel } from './synthesize.mjs';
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
const fingerprint = (...parts) => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 20);

/** Speak a clip's narration into `<folder>/<id>.wav`; a voice that already says these words this way is kept. */
export async function speakClip(definition, id, folder, baseDir) {
  const config = definition.narrationConfig ?? {};
  const { text, spoken } = clipNarration(definition, baseDir);
  const file = path.join(folder, `${id}.wav`);
  const made = fingerprint(spoken, config);
  const beside = wordsBeside(file);
  if (fs.existsSync(file) && fs.existsSync(beside) && JSON.parse(fs.readFileSync(beside, 'utf8')).made === made) return { file, kept: true };
  fs.mkdirSync(folder, { recursive: true });
  const { engine, words } = await synthesize(spoken, file, config);
  const timed = alignWords(text, words);
  fs.writeFileSync(beside, `${JSON.stringify({ version: 1, made, voice: `${engine}/${voiceLabel(engine, config)}`, words: timed ?? undefined }, null, 1)}\n`);
  return { file, kept: false };
}

/** Word times of a recording from speech alignment, kept in `cacheDir` until the recording or the text changes. */
function alignVoice(file, text, durationMs, cacheDir) {
  const key = fingerprint(crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'), text);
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

/** Length and word times of a recording that says `text`. */
export function readVoice(file, text, cacheDir) {
  const durationMs = mediaMs(file);
  const said = String(text).split(/\s+/).filter(Boolean);
  const saved = readWordsFile(wordsBeside(file));
  const words = saved?.length ? saved : alignVoice(file, text, durationMs, cacheDir);
  // Times saved for an older text still help: the words both have in common keep theirs.
  const timed = words.length === said.length && words.every((word, index) => word.text === said[index]) ? words : alignWords(text, words);
  return { file, durationMs, words: timed };
}
