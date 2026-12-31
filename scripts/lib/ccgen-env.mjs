// The voices of CC-Gen-Ultimate, the author's subtitle and dubbing app, through its command line `ccgen`.
//
// The app keeps its own models, so nothing is installed here. A recording definition can come from anyone, so it never
// says which program to run: `ccgen` is found on the PATH, in the app's install folders, or through DEMO_VIDEO_CCGEN.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/** What speaks with a saved voice. ZONOS3-Mini allows any use; the other two are for non-commercial work. */
export const CCGEN_MODELS = ['zonos', 'omnivoice', 'xtts'];
export const DEFAULT_CCGEN_MODEL = 'zonos';
const PROGRAM = process.platform === 'win32' ? 'ccgen.exe' : 'ccgen';
const LIST_TIMEOUT_MS = 120_000;
const STOCK_KEY = /^(kokoro|piper):\S+$/;

let listed;

function installFolders() {
  const app = 'CC-Gen-Ultimate';
  if (process.platform !== 'win32') return [`/opt/${app}`];
  return [process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', app),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, app)].filter(Boolean);
}

/**
 * The program and its first arguments, or null when CC-Gen-Ultimate is not on this computer. DEMO_VIDEO_CCGEN names it
 * elsewhere: the path of `ccgen` or of the Linux AppImage, or a JSON list of a program and its arguments.
 */
export function ccgenCommand() {
  const named = process.env.DEMO_VIDEO_CCGEN;
  if (named !== undefined) {
    if (!named.trim()) return null;
    if (named.trim().startsWith('[')) return JSON.parse(named);
    return named.endsWith('.AppImage') ? [named, 'cli'] : [named];
  }
  const folders = [...(process.env.PATH ?? '').split(path.delimiter).filter((folder) => path.isAbsolute(folder)), ...installFolders()];
  const found = folders.map((folder) => path.join(folder, PROGRAM)).find((file) => fs.existsSync(file));
  return found ? [found] : null;
}

/** Whether a voice is one of CC-Gen's ready-made ones, named by its key (`kokoro:af_heart`). */
export function isCcgenStock(voice) {
  return STOCK_KEY.test(voice ?? '');
}

/** CC-Gen's voices as { saved, stock }, asked for once; null when the app is not on this computer. */
export function ccgenVoices() {
  if (listed !== undefined) return listed;
  const command = ccgenCommand();
  if (!command) return null;
  try {
    const answer = execFileSync(command[0], [...command.slice(1), 'voices', 'list', '--json'],
      { encoding: 'utf8', timeout: LIST_TIMEOUT_MS, windowsHide: true, maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'pipe'] });
    const { saved, stock } = JSON.parse(answer);
    listed = { saved, stock };
  } catch (error) {
    const reason = String(error.stderr ?? '').trim().split('\n').at(-1) || error.message;
    throw new Error(`CC-Gen-Ultimate did not list its voices: ${reason}`, { cause: error });
  }
  return listed;
}

/** The voice with a name or key, with `own` true for one the user saved; undefined when CC-Gen has none. */
export function findCcgenVoice(id) {
  const { saved = [], stock = [] } = ccgenVoices() ?? {};
  const own = saved.find((voice) => voice.key === id) ?? saved.find((voice) => voice.name.toLowerCase() === String(id).toLowerCase());
  const ready = stock.find((voice) => voice.key === id);
  return own ? { ...own, own: true } : ready && { ...ready, own: false };
}

/** The voice a narrationConfig names. Throws when it is not there, or is a person's voice without their recorded consent. */
export function usableCcgenVoice(id) {
  if (!ccgenCommand()) {
    throw new Error('engine "ccgen" needs CC-Gen-Ultimate on this computer: https://github.com/ShahFaisalGfG/CC-Gen-Ultimate/releases');
  }
  const voice = findCcgenVoice(id);
  if (!voice) throw new Error(`CC-Gen-Ultimate has no voice named "${id}". List them with: studio.mjs voices --provider ccgen`);
  if (voice.own && voice.consent !== true) {
    throw new Error(`"${voice.name}" is a person's voice, and CC-Gen-Ultimate has no consent recording for it, so it can't narrate here. `
      + 'Record the consent in CC-Gen-Ultimate, or make the voice here with: studio.mjs clone');
  }
  return voice;
}

/** What to know before publishing narration in a voice, or null when any use is allowed. */
export function ccgenUseWarning(voice, model) {
  if (voice.own) return model === DEFAULT_CCGEN_MODEL ? null : `${model} is licensed for non-commercial use only.`;
  if (voice.use === 'any') return null;
  return voice.use === 'personal' ? `${voice.name} is licensed for personal use only.`
    : `The license of ${voice.name} is unclear about commercial use. Read its model card first.`;
}

/** A new folder for the clips of one run. */
export function ccgenClipFolder() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'demo-video-ccgen-'));
}
