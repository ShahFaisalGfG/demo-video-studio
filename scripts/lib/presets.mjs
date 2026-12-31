// Creator presets: one name sets sensible recording and delivery defaults for a kind of video.
//
// A preset fills only the fields a definition leaves out; every value stays overridable. Recording defaults go
// into the recording definition (viewport, output size, stage), delivery defaults into delivery.json (captions,
// loudness, audio channels, length limits). The numbers follow platform guidance current in December 2026:
// YouTube plays back near -14 LUFS, Shorts and Reels run up to 3 minutes, Udemy wants audio on both channels,
// and App Store previews are 15 to 30 seconds at 886x1920 without zooms.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** The size of a wide video that names no other one. */
export const DEFAULT_OUTPUT = { width: 2560, height: 1440 };
const DARK_STAGE = { color: '#0b1020', borderRadius: 16, padding: 32 };

export const PRESETS = {
  'product-demo': {
    summary: 'Product demo or feature launch, 60-120 s, 16:9 QHD with the dark stage',
    recording: {
      viewport: { width: 1920, height: 1080 },
      outputSize: { width: 2560, height: 1440 },
      background: DARK_STAGE,
    },
    delivery: { captionStyle: { preset: 'clean' }, loudness: 'youtube', audioChannels: 2 },
  },
  'youtube-tutorial': {
    summary: 'Long-form how-to for YouTube, 16:9 QHD, a 1600x900 page so text reads larger, chapters',
    recording: {
      viewport: { width: 1600, height: 900 },
      outputSize: { width: 2560, height: 1440 },
      background: DARK_STAGE,
    },
    delivery: { captionStyle: { preset: 'clean' }, loudness: 'youtube', audioChannels: 2, chapters: true },
  },
  'short-vertical': {
    summary: 'YouTube Shorts, TikTok, or Reels: 1080x1920, headline above the window, word-highlight captions',
    recording: {
      viewport: { width: 1080, height: 960 },
      outputSize: { width: 1080, height: 1920 },
      background: { color: '#0b1020', borderRadius: 24, padding: 36 },
    },
    delivery: { captionStyle: { preset: 'creator' }, loudness: 'youtube', audioChannels: 2, maxDurationSeconds: 180 },
  },
  'square-social': {
    summary: 'LinkedIn and X feed video: 1080x1080 with word-highlight captions',
    recording: {
      viewport: { width: 1200, height: 900 },
      outputSize: { width: 1080, height: 1080 },
      background: { color: '#0b1020', borderRadius: 20, padding: 32 },
    },
    delivery: { captionStyle: { preset: 'creator', wordsPerLine: 4 }, loudness: 'youtube', audioChannels: 2,
      maxDurationSeconds: 140 },
  },
  'course-lesson': {
    summary: 'Course lecture for Udemy, Teachable, or training: 16:9 QHD, sidecar captions, stereo audio at -16 LUFS',
    recording: {
      viewport: { width: 1600, height: 900 },
      outputSize: { width: 2560, height: 1440 },
      background: { color: '#0b1020', borderRadius: 12, padding: 24 },
    },
    delivery: { captionStyle: { preset: 'clean' }, burnCaptions: false, loudness: 'podcast', audioChannels: 2,
      chapters: true },
  },
  'app-preview': {
    summary: 'App Store style preview of a web app: 886x1920, app footage only, no zooms, 15-30 s',
    recording: {
      viewport: { width: 443, height: 960 },
      outputSize: { width: 886, height: 1920 },
      background: { enabled: false },
      chrome: false,
      zoom: false,
    },
    delivery: { captionStyle: { preset: 'minimal' }, loudness: 'youtube', audioChannels: 2, audioBitrate: '256k',
      minDurationSeconds: 15, maxDurationSeconds: 30 },
  },
};

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Fill missing fields of `target` from `defaults`, recursing into objects; values the target sets win. */
function fillDefaults(target, defaults) {
  const result = { ...target };
  for (const [key, value] of Object.entries(defaults)) {
    if (!(key in result)) result[key] = structuredClone(value);
    else if (isObject(result[key]) && isObject(value)) result[key] = fillDefaults(result[key], value);
  }
  return result;
}

/** The preset entry for a name, with a clear error for an unknown one. */
export function presetFor(name) {
  const preset = PRESETS[name];
  if (!preset) throw new Error(`Unknown preset "${name}". Use one of: ${Object.keys(PRESETS).join(', ')}.`);
  return preset;
}

/**
 * A definition with an output size: a wide page is finished 1440 pixels high in its own shape. Tall and square pages, a
 * GIF, and a definition that names a size stay as they are.
 */
function withOutputSize(definition) {
  const { width, height } = definition.viewport ?? DEFAULT_OUTPUT;
  if (definition.outputSize || definition.film?.size || definition.outputFormat === 'gif' || width < height * 1.3) return definition;
  return { ...definition, outputSize: { width: Math.round((DEFAULT_OUTPUT.height * width) / height / 4) * 4, height: DEFAULT_OUTPUT.height } };
}

/** A recording definition with its preset's recording defaults and an output size filled in. */
export function applyRecordingPreset(definition) {
  return withOutputSize(definition.preset ? fillDefaults(definition, presetFor(definition.preset).recording) : definition);
}

/** The definition file and the files it extends, nearest first. */
function definitionFiles(file) {
  const files = [];
  for (let next = path.resolve(file); next;) {
    if (files.some((known) => known.file === next)) throw new Error(`${next} extends itself.`);
    const source = fs.readFileSync(next);
    const definition = JSON.parse(source.toString('utf8'));
    files.push({ file: next, source, definition });
    next = definition.extends ? path.resolve(path.dirname(next), definition.extends) : null;
  }
  return files;
}

/** Read a recording definition with the settings of the file it `extends` and of its preset filled in. */
export function readDefinition(file) {
  const [{ definition }, ...shared] = definitionFiles(file);
  const { extends: _, ...filled } = shared.reduce((result, base) => fillDefaults(result, base.definition), definition);
  return applyRecordingPreset(filled);
}

/** SHA-256 of a definition file, the files it extends, and `extra`; of a file alone, its own SHA-256. */
export function definitionHash(file, extra = '') {
  return definitionFiles(file).reduce((hash, { source }) => hash.update(source), crypto.createHash('sha256')).update(extra).digest('hex');
}

/** A delivery specification with its preset's delivery defaults filled in (unchanged when it names no preset). */
export function applyDeliveryPreset(spec) {
  return spec.preset ? fillDefaults(spec, presetFor(spec.preset).delivery) : spec;
}
