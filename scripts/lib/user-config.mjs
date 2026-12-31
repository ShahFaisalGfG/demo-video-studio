// The user's own narration defaults, kept in ~/.demo_video/config.json and changed with `studio.mjs config`.
//
// Order: a video's own narrationConfig, then this file, then the built-in defaults. A video that names a voice keeps
// it: see withUserDefaults. Settings that belong to one video (pronunciations, silences, local model files, voice
// candidates, kokoroLang, piperSpeaker) are not offered here.

import fs from 'node:fs';
import path from 'node:path';
import { CCGEN_MODELS, DEFAULT_CCGEN_MODEL } from './ccgen-env.mjs';
import { CLONE_MODEL_NAMES, readVoiceProfile, voiceProfileDir } from './clone-env.mjs';
import { DEFAULT_KOKORO_PRECISION, DEFAULT_KOKORO_VOICE, KOKORO_MODELS, KOKORO_VOICES } from './kokoro-env.mjs';
import { DEFAULT_MAX_SENTENCE_WORDS } from './narration-text.mjs';
import { demoVideoHome } from './npm-env.mjs';
import { definitionHash, readDefinition } from './presets.mjs';
import { DEFAULT_ENGINE, DEFAULT_PIPER_VOICE, ENGINES } from './synthesize.mjs';

export const DEFAULT_BUFFER_MS = 450;
/** Piper voice names, such as en_US-ryan-medium. */
export const PIPER_VOICE_PATTERN = /^[a-z]{2,3}_[A-Z]{2}-\w+-(x_low|low|medium|high)$/;

const oneOf = (...allowed) => ({
  parse: (value) => (value === 'null' && allowed.includes(null) ? null : value),
  problem: (value) => (allowed.includes(value) ? null : `must be one of ${allowed.join(', ')}`),
});
const numberIn = (minimum, maximum, whole = false) => ({
  parse: (value) => (typeof value === 'string' && value.trim() ? Number(value) : value),
  problem: (value) => (typeof value === 'number' && value >= minimum && value <= maximum && (!whole || Number.isInteger(value))
    ? null : `must be a ${whole ? 'whole ' : ''}number from ${minimum} to ${maximum}`),
});
const yesOrNo = {
  parse: (value) => ({ true: true, false: false })[value] ?? value,
  problem: (value) => (typeof value === 'boolean' ? null : 'must be true or false'),
};
const text = (problem) => ({ parse: (value) => value, problem });

/** Every setting a user can change, with its built-in default. */
export const USER_SETTINGS = {
  engine: { default: DEFAULT_ENGINE, about: 'narration engine; "clone" is your own cloned voice, "ccgen" a voice of CC-Gen-Ultimate', ...oneOf(...ENGINES) },
  kokoroVoice: { default: DEFAULT_KOKORO_VOICE, about: 'Kokoro voice',
    ...text((value) => (KOKORO_VOICES.includes(value) ? null : 'must be a Kokoro voice; run: studio.mjs voices --provider kokoro')) },
  kokoroPrecision: { default: DEFAULT_KOKORO_PRECISION, about: 'Kokoro model size: fp32 is the cleanest, int8 the smallest',
    ...oneOf(...Object.keys(KOKORO_MODELS)) },
  piperVoice: { default: DEFAULT_PIPER_VOICE, about: 'Piper voice',
    ...text((value) => (PIPER_VOICE_PATTERN.test(value) ? null : 'must be a Piper voice such as en_US-ryan-medium; run: studio.mjs voices --provider piper')) },
  speaker: { default: 'MALE', about: 'TinyTTS voice', ...oneOf('MALE', 'FEMALE') },
  cloneVoice: { default: null, about: 'cloned voice, by its profile name', ...text((value) => {
    try {
      voiceProfileDir(value);
      return null;
    } catch (error) {
      return `is not a voice profile name: ${error.message}`;
    }
  }) },
  cloneModel: { default: 'auto', about: 'cloning engine', ...oneOf('auto', ...CLONE_MODEL_NAMES) },
  cloneDevice: { default: 'auto', about: 'processor for the cloning engine', ...oneOf('auto', 'gpu', 'cpu') },
  cloneLanguage: { default: null, about: 'language the cloned voice speaks, such as en or es',
    ...text((value) => (/^[a-z]{2,3}$/.test(value) ? null : 'must be a language code such as en or es')) },
  ccgenVoice: { default: null, about: 'CC-Gen-Ultimate voice, by its name or key',
    ...text((value) => (typeof value === 'string' && value.trim() ? null : 'must be a voice; run: studio.mjs voices --provider ccgen')) },
  ccgenModel: { default: DEFAULT_CCGEN_MODEL, about: 'what speaks with your own CC-Gen-Ultimate voices', ...oneOf(...CCGEN_MODELS) },
  ccgenLanguage: { default: null, about: 'language a CC-Gen-Ultimate voice speaks; null is its own',
    ...text((value) => (/^[a-z]{2,3}$/.test(value) ? null : 'must be a language code such as en or es')) },
  fallbackEngine: { default: null, about: 'engine to use when the first one fails; null stops instead',
    ...oneOf(null, ...ENGINES.filter((engine) => !['clone', 'ccgen'].includes(engine))) },
  speed: { default: 1, about: 'speaking speed; above 1 is faster', ...numberIn(0.5, 2) },
  bufferMs: { default: DEFAULT_BUFFER_MS, about: 'pause after each narrated line, in milliseconds', ...numberIn(0, 5000, true) },
  strictNarration: { default: false, about: 'stop on long sentences and unknown abbreviations', ...yesOrNo },
  maxSentenceWords: { default: DEFAULT_MAX_SENTENCE_WORDS, about: 'longest sentence the narration review accepts', ...numberIn(5, 100, true) },
  audioMastering: { default: true, about: 'level and clean the narration track', ...yesOrNo },
};

/** File that holds the user's settings. */
export function userConfigFile() {
  return path.join(demoVideoHome(), 'config.json');
}

/** Parse and check one value; returns it in its stored type, or throws a plain message. */
function checkSetting(key, value) {
  const setting = USER_SETTINGS[key];
  if (!setting) throw new Error(`"${key}" is not a setting. Settings: ${Object.keys(USER_SETTINGS).join(', ')}.`);
  const parsed = setting.parse(value);
  const problem = setting.problem(parsed);
  if (problem) throw new Error(`${key} ${problem} (got ${JSON.stringify(value)}).`);
  return parsed;
}

/** Check the settings together: a cloned voice needs a finished profile, and a fallback must be another engine. */
function checkTogether(config) {
  if (config.engine === 'clone' && !config.cloneVoice) {
    throw new Error('engine "clone" needs a cloned voice. Set it by name: studio.mjs config set voice <profile name>.');
  }
  if (config.engine === 'ccgen' && !config.ccgenVoice) {
    throw new Error('engine "ccgen" needs a voice of CC-Gen-Ultimate. Set it by name: studio.mjs config set voice <name>.');
  }
  if (config.fallbackEngine && config.fallbackEngine === (config.engine ?? DEFAULT_ENGINE)) {
    throw new Error(`fallbackEngine must differ from engine (both are ${config.fallbackEngine}).`);
  }
}

/** The user's checked settings; an empty object when none are saved. */
export function readUserConfig() {
  const file = userConfigFile();
  if (!fs.existsSync(file)) return {};
  const repair = `Correct ${file}, or run: studio.mjs config reset`;
  let saved;
  try {
    saved = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`Your saved defaults are not valid JSON (${error.message}). ${repair}`, { cause: error });
  }
  if (saved === null || typeof saved !== 'object' || Array.isArray(saved)) {
    throw new Error(`Your saved defaults must be a JSON object. ${repair}`);
  }
  try {
    const config = Object.fromEntries(Object.entries(saved).map(([key, value]) => [key, checkSetting(key, value)]));
    checkTogether(config);
    return config;
  } catch (error) {
    throw new Error(`Your saved defaults have a problem: ${error.message} ${repair}`, { cause: error });
  }
}

function writeUserConfig(config) {
  const file = userConfigFile();
  if (!Object.keys(config).length) {
    fs.rmSync(file, { force: true });
    return;
  }
  const partial = `${file}.${process.pid}.partial`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(partial, `${JSON.stringify(config, null, 2)}\n`);
    fs.renameSync(partial, file);
  } finally {
    fs.rmSync(partial, { force: true });
  }
}

/** Save several settings at once, after checking each of them and the result as a whole. */
export function setUserConfig(changes) {
  const checked = Object.fromEntries(Object.entries(changes).map(([key, value]) => [key, checkSetting(key, value)]));
  if (checked.cloneVoice) readVoiceProfile(checked.cloneVoice);
  const config = { ...readUserConfig(), ...checked };
  checkTogether(config);
  writeUserConfig(config);
  return config;
}

/** Return the named settings, or all of them, to the built-in defaults. */
export function resetUserConfig(keys = []) {
  if (!keys.length) {
    writeUserConfig({});
    return {};
  }
  const config = readUserConfig();
  for (const key of keys) {
    if (!(key in USER_SETTINGS)) checkSetting(key);
    delete config[key];
  }
  checkTogether(config);
  writeUserConfig(config);
  return config;
}

/** Every setting with the value in force, the built-in default, and whether the user changed it. */
export function describeUserConfig(config = readUserConfig()) {
  return Object.entries(USER_SETTINGS).map(([key, setting]) => ({
    key, value: key in config ? config[key] : setting.default, default: setting.default, changed: key in config, about: setting.about,
  }));
}

/**
 * A video's narrationConfig with the user's defaults behind it. The video's own values always win. Two rules keep the
 * defaults from working against a voice the video chose: without an engine of its own, a video that names a Kokoro
 * voice or lists voice candidates keeps the built-in engine, and a video that names its own cloned or
 * CC-Gen-Ultimate voice ignores the default model and language, which belong to another voice.
 */
export function withUserDefaults(narration = {}, user = readUserConfig()) {
  const defaults = { ...user };
  const choosesKokoro = ['kokoroVoice', 'kokoroModel', 'kokoroVoices', 'kokoroLang'].some((key) => narration[key]);
  if (!narration.engine && (choosesKokoro || (narration.voiceCandidates ?? []).length > 1)) delete defaults.engine;
  // A video that sets only the language chose it for the built-in voice.
  if (narration.kokoroLang && !narration.kokoroVoice) delete defaults.kokoroVoice;
  if (narration.cloneVoice) {
    delete defaults.cloneModel;
    delete defaults.cloneLanguage;
  }
  if (narration.ccgenVoice) {
    delete defaults.ccgenModel;
    delete defaults.ccgenLanguage;
  }
  const merged = { ...defaults, ...narration };
  // A fallback and an engine that come from different places can name the same one, which leaves nothing to fall back to.
  if (!(narration.engine && 'fallbackEngine' in narration) && merged.fallbackEngine === (merged.engine ?? DEFAULT_ENGINE)) {
    if (narration.fallbackEngine) merged.fallbackEngine = null;
    else delete merged.fallbackEngine;
  }
  return merged;
}

/**
 * Fingerprint of a recording definition and the user defaults that apply to it. Narration made under other settings
 * is stale. A default the video overrides does not count, and without user defaults this is the `definitionHash`.
 */
export function narrationFingerprint(definitionPath, user = readUserConfig()) {
  const own = readDefinition(definitionPath).narrationConfig ?? {};
  const applied = Object.entries(withUserDefaults(own, user)).filter(([key]) => !(key in own))
    .sort(([left], [right]) => left.localeCompare(right));
  return definitionHash(definitionPath, applied.length ? JSON.stringify(applied) : '');
}
