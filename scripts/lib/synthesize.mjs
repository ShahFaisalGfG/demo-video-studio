// Local text-to-speech abstraction.
//
// Kokoro v1.0 is the primary engine and defaults to the am_michael US English
// male voice with the full-precision model. One Kokoro worker process serves a
// whole narration batch, so the model loads once; "ccgen" keeps CC-Gen-Ultimate's
// command line open in the same way. Piper is the second engine,
// selected with engine "piper" or allowed as fallbackEngine. TinyTTS remains an
// explicit last-resort fallback. A failure never changes voices unless the
// definition names a fallback engine.

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ensurePiperEnv } from './piper-venv.mjs';
import { demoVideoHome } from './npm-env.mjs';
import { runInstaller } from './python-venv.mjs';
import { DEFAULT_KOKORO_VOICE, ensureKokoroEnv, kokoroLanguage } from './kokoro-env.mjs';
import { cloneEnvironment, cloneModelDir, ensureCloneEnv, licenseWarning, readVoiceProfile, resolveCloneModel, voiceProfileDir } from './clone-env.mjs';
import { DEFAULT_CCGEN_MODEL, ccgenClipFolder, ccgenCommand, ccgenUseWarning, isCcgenStock, usableCcgenVoice } from './ccgen-env.mjs';

export const ENGINES = ['kokoro', 'piper', 'tiny-tts', 'clone', 'ccgen'];
export const DEFAULT_ENGINE = 'kokoro';
export const DEFAULT_PIPER_VOICE = 'en_US-ryan-medium';
const WORKER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'kokoro-worker.py');
const CLONE_WORKER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'clone-worker.py');
// A first cloning run downloads gigabytes of model files before it answers, and a CPU take can be slow.
const CLONE_START_MS = 3_600_000;
const CLONE_CLIP_MS = 900_000;
// The model load and one clip each take seconds; a worker silent this long is stalled and is stopped.
const KOKORO_START_MS = 180_000;
const KOKORO_CLIP_MS = 120_000;

let tinyTtsInstance;
let kokoroWorker;
let cloneWorker;
let ccgenWorker;

async function getTinyTts() {
  if (!tinyTtsInstance) {
    const { default: TinyTTS } = await import('tiny-tts');
    tinyTtsInstance = new TinyTTS();
  }
  return tinyTtsInstance;
}

async function synthesizeWithTinyTts(text, outPath, { speaker = 'MALE', speed = 1.0 } = {}) {
  const tts = await getTinyTts();
  await tts.speak(text, { output: outPath, speaker, speed });
}

/** Folder of downloaded Piper voices, beside Piper's default environment. */
export function piperVoiceDir() {
  return path.join(demoVideoHome(), '.demovideo_voices');
}

/** Whether a Piper voice and its settings file are in `voiceDir`. */
export function piperVoicePresent(voice, voiceDir = piperVoiceDir()) {
  return ['.onnx', '.onnx.json'].every((extension) => fs.existsSync(path.join(voiceDir, voice + extension)));
}

/** Install Piper when missing and download one voice; returns the voice's model file. */
export function ensurePiperVoice(voice) {
  return ensurePiperModel(piperVoiceDir(), ensurePiperEnv().pythonBin, voice);
}

function ensurePiperModel(voiceDir, pythonBin, voice) {
  const modelPath = path.join(voiceDir, `${voice}.onnx`);
  if (piperVoicePresent(voice, voiceDir)) return modelPath;

  fs.mkdirSync(voiceDir, { recursive: true });
  console.log(`[synthesize] downloading piper voice "${voice}" (one-time, ~60MB)...`);
  runInstaller(pythonBin, ['-I', '-m', 'piper.download_voices', voice, '--download-dir', voiceDir],
    `The Piper voice "${voice}" did not download.`);
  return modelPath;
}

function synthesizeWithPiper(text, outPath, cfg = {}) {
  const { piperVoice = DEFAULT_PIPER_VOICE, piperModel, piperSpeaker } = cfg;
  if (cfg.venvDir) console.warn('[synthesize] narrationConfig.venvDir is ignored: Piper always runs from ~/.demo_video.');
  const { piperBin, pythonBin } = ensurePiperEnv();
  const modelPath = piperModel || ensurePiperModel(piperVoiceDir(), pythonBin, piperVoice);

  const args = ['--model', modelPath, '--output_file', outPath,
    '--length-scale', String(1 / (cfg.speed ?? 1))];
  if (piperSpeaker !== undefined) args.push('--speaker', String(piperSpeaker));
  execFileSync(piperBin, args, { input: text, stdio: ['pipe', 'ignore', 'ignore'] });
}

/** One line of a worker's output as an object, or null for anything a library printed in between. */
function readObject(line) {
  if (!line.startsWith('{')) return null;
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

function readReply(worker, line) {
  const reply = readObject(line);
  if (!reply) return;
  if (reply.ready) {
    worker.started(reply);
    return;
  }
  const job = worker.pending.get(reply.id);
  if (!job) return;
  worker.pending.delete(reply.id);
  if (reply.ok) job.resolve(reply);
  else job.reject(new Error(reply.error));
}

/** Start one Kokoro worker for a model; it answers JSON lines until disposeSynthesizer closes it. */
async function startKokoro(cfg) {
  const { python, model, voices } = await ensureKokoroEnv(cfg);
  if (kokoroWorker?.model === model && kokoroWorker.voices === voices) return kokoroWorker;
  await disposeKokoro();
  const child = spawn(python, ['-I', WORKER, model, voices], { stdio: ['pipe', 'pipe', 'inherit'] });
  const worker = { model, voices, child, pending: new Map(), sequence: 0 };
  worker.ready = new Promise((resolve, reject) => {
    worker.started = resolve;
    worker.failed = reject;
  });
  readline.createInterface({ input: child.stdout }).on('line', (line) => readReply(worker, line));
  const stop = (error) => {
    worker.failed(error);
    for (const job of worker.pending.values()) job.reject(error);
    worker.pending.clear();
    if (kokoroWorker === worker) kokoroWorker = undefined;
  };
  child.once('error', stop);
  child.stdin.on('error', stop);
  child.once('exit', (code) => stop(new Error(`Kokoro worker exited with code ${code}.`)));
  kokoroWorker = worker;
  await withTimeout(worker.ready, KOKORO_START_MS, worker, 'Kokoro did not load its model');
  return worker;
}

/** Wait for a worker promise; on timeout stop the worker so no clip waits forever. */
async function withTimeout(promise, ms, worker, message) {
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => {
      worker.child.kill();
      reject(new Error(`${message} within ${ms / 1000} seconds.`));
    }, ms);
  });
  try {
    return await Promise.race([promise, expired]);
  } finally {
    clearTimeout(timer);
  }
}

async function synthesizeWithKokoro(text, outPath, cfg = {}) {
  const worker = await startKokoro(cfg);
  const id = ++worker.sequence;
  const reply = new Promise((resolve, reject) => worker.pending.set(id, { resolve, reject }));
  worker.child.stdin.write(`${JSON.stringify({
    id, text, output: path.resolve(outPath), voice: cfg.kokoroVoice ?? DEFAULT_KOKORO_VOICE,
    speed: cfg.speed ?? 1, lang: kokoroLanguage(cfg),
  })}\n`);
  const { words } = await withTimeout(reply, KOKORO_CLIP_MS, worker, 'Kokoro did not finish a clip');
  return words ?? undefined;
}

/** Start the cloning worker for a voice profile and engine; it measures its own speed before answering. */
async function startClone(cfg) {
  const model = resolveCloneModel(cfg);
  const profileDir = voiceProfileDir(cfg.cloneVoice);
  readVoiceProfile(cfg.cloneVoice);
  const key = `${model}|${profileDir}|${cfg.cloneDevice ?? 'auto'}`;
  if (cloneWorker?.key === key) return cloneWorker;
  await disposeClone();
  const warning = licenseWarning(model);
  if (warning) console.warn(`[clone] WARNING: ${warning}`);
  const python = ensureCloneEnv(model);
  const child = spawn(python, ['-I', CLONE_WORKER, 'serve', model, cfg.cloneDevice ?? 'auto', profileDir, cloneModelDir()],
    { stdio: ['pipe', 'pipe', 'inherit'], env: cloneEnvironment() });
  const worker = { key, model, child, pending: new Map(), sequence: 0 };
  worker.ready = new Promise((resolve, reject) => {
    worker.started = resolve;
    worker.failed = reject;
  });
  readline.createInterface({ input: child.stdout }).on('line', (line) => readReply(worker, line));
  const stop = (error) => {
    worker.failed(error);
    for (const job of worker.pending.values()) job.reject(error);
    worker.pending.clear();
    if (cloneWorker === worker) cloneWorker = undefined;
  };
  child.once('error', stop);
  child.stdin.on('error', stop);
  child.once('exit', (code) => stop(new Error(`Voice-cloning worker exited with code ${code}.`)));
  cloneWorker = worker;
  const ready = await withTimeout(worker.ready, CLONE_START_MS, worker, 'The voice-cloning engine did not load');
  console.log(`[clone] ${model} on ${ready.device}: ${ready.rtf} seconds of work per second of speech `
    + `(a 5-minute narration takes about ${Math.ceil(ready.rtf * 5)} minutes).`);
  return worker;
}

/** Speak one clip in the profile's voice; returns the worker's checks (similarity, takes, run-on). */
async function synthesizeWithClone(text, outPath, cfg) {
  const worker = await startClone(cfg);
  const id = ++worker.sequence;
  const reply = new Promise((resolve, reject) => worker.pending.set(id, { resolve, reject }));
  worker.child.stdin.write(`${JSON.stringify({ id, text, output: path.resolve(outPath), language: cfg.cloneLanguage })}\n`);
  const result = await withTimeout(reply, CLONE_CLIP_MS, worker, 'The voice-cloning engine did not finish a clip');
  if (result.belowFloor || result.ranOn) {
    console.warn(`[clone] kept the best of ${result.takes} takes; `
      + `${result.ranOn ? 'it still runs long' : `its voice similarity ${result.similarity} is under the profile's floor`}: `
      + JSON.stringify(text.slice(0, 60)));
  }
  return { similarity: result.similarity, takes: result.takes, ranOn: result.ranOn, belowFloor: result.belowFloor,
    model: worker.model };
}

/** Take one event line of `ccgen speak --json`; events about a clip name its file. */
function readCcgenEvent(worker, line) {
  const { event, input, message, ok, unclear } = readObject(line) ?? {};
  if (event === 'done' && !ok) worker.reason = message; // A refusal, such as a license to accept, says why here.
  if (event === 'warning') console.warn(`[ccgen] ${message}`);
  const job = worker.pending.get(input);
  if (!job) return;
  if (event === 'speech') job.unclear = unclear;
  if (event !== 'file' && event !== 'error') return;
  worker.pending.delete(input);
  if (event === 'file') job.resolve({ unclear: job.unclear });
  else job.reject(new Error(message));
}

/** Start `ccgen speak` for a voice; it loads the voice for the first clip and waits for more until it is closed. */
async function startCcgen(cfg) {
  const voice = usableCcgenVoice(cfg.ccgenVoice);
  const model = cfg.ccgenModel ?? DEFAULT_CCGEN_MODEL;
  const language = cfg.ccgenLanguage ?? voice.language;
  const key = `${voice.key}|${model}|${language}`;
  if (ccgenWorker?.key === key) return ccgenWorker;
  await disposeCcgen();
  const warning = ccgenUseWarning(voice, model);
  if (warning) console.warn(`[ccgen] WARNING: ${warning}`);
  const folder = ccgenClipFolder();
  const [program, ...first] = ccgenCommand();
  const child = spawn(program, [...first, 'speak', '--lines', '-', '--output-dir', folder, '--voice', voice.key,
    '--to', language, '--voices', model, '--existing', 'replace', '--json'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const worker = { key, folder, child, pending: new Map(), sequence: 0 };
  readline.createInterface({ input: child.stdout }).on('line', (line) => readCcgenEvent(worker, line));
  const stop = (error) => {
    for (const job of worker.pending.values()) job.reject(error);
    worker.pending.clear();
    if (ccgenWorker === worker) ccgenWorker = undefined;
    fs.rmSync(folder, { recursive: true, force: true });
  };
  child.once('error', stop);
  child.stdin.on('error', () => {}); // It ended early; "close" says why.
  child.once('close', (code) => stop(new Error(worker.reason ?? `ccgen ended with code ${code}.`)));
  ccgenWorker = worker;
  return worker;
}

/** Speak one clip with a CC-Gen-Ultimate voice. It speaks at one pace, so another speed is made by FFmpeg. */
async function synthesizeWithCcgen(text, outPath, cfg) {
  const worker = await startCcgen(cfg);
  const name = `${++worker.sequence}.wav`;
  const reply = new Promise((resolve, reject) => worker.pending.set(name, { resolve, reject }));
  worker.child.stdin.write(`${JSON.stringify({ text, out: name })}\n`);
  // The first clip may wait for the app to download its model.
  const { unclear } = await withTimeout(reply, worker.sequence === 1 ? CLONE_START_MS : CLONE_CLIP_MS, worker, 'ccgen did not finish a clip');
  if (unclear) console.warn(`[ccgen] this line may be hard to understand, so listen to it: ${JSON.stringify(text.slice(0, 60))}`);
  const spoken = path.join(worker.folder, name);
  if ((cfg.speed ?? 1) === 1) fs.copyFileSync(spoken, outPath);
  else {
    const { default: ffmpeg } = await import('ffmpeg-static');
    execFileSync(ffmpeg, ['-v', 'error', '-y', '-i', spoken, '-af', `atempo=${cfg.speed}`, outPath]);
  }
  fs.rmSync(spoken, { force: true });
}

/** Voice label recorded in manifests and reports for an engine. */
export function voiceLabel(engine, cfg = {}) {
  if (engine === 'kokoro') return cfg.kokoroVoice ?? DEFAULT_KOKORO_VOICE;
  if (engine === 'clone') return `${cfg.cloneVoice} (${resolveCloneModel(cfg)})`;
  if (engine === 'ccgen') return isCcgenStock(cfg.ccgenVoice) ? cfg.ccgenVoice : `${cfg.ccgenVoice} (${cfg.ccgenModel ?? DEFAULT_CCGEN_MODEL})`;
  if (engine === 'piper') return cfg.piperModel ? path.basename(cfg.piperModel) : cfg.piperVoice ?? DEFAULT_PIPER_VOICE;
  return cfg.speaker ?? 'MALE';
}

/** Run one engine; returns { words } from engines that time their words (Kokoro) and { clone } checks from cloning. */
async function runEngine(engine, text, outPath, cfg) {
  if (engine === 'kokoro') return { words: await synthesizeWithKokoro(text, outPath, cfg) };
  if (engine === 'clone') return { clone: await synthesizeWithClone(text, outPath, cfg) };
  if (engine === 'ccgen') await synthesizeWithCcgen(text, outPath, cfg);
  else if (engine === 'piper') synthesizeWithPiper(text, outPath, cfg);
  else await synthesizeWithTinyTts(text, outPath, cfg);
  return {};
}

/**
 * Generate one WAV narration clip with the configured engine, or its explicitly named fallback.
 * Returns the engine and voice used, `words` ({ text, start, end } in seconds per spoken token) when known, and
 * `clone` (voice similarity, takes, and run-on checks) for cloned narration.
 */
export async function synthesize(text, outPath, cfg = {}) {
  const engine = cfg.engine ?? DEFAULT_ENGINE;
  const fallback = cfg.fallbackEngine ?? null;
  const speed = cfg.speed ?? 1;
  if (!Number.isFinite(speed) || speed <= 0) throw new Error('Narration speed must be a positive number.');
  if (!ENGINES.includes(engine)) throw new Error(`Unsupported narration engine "${engine}". Use ${ENGINES.join(', ')}.`);
  if (fallback !== null && (!ENGINES.includes(fallback) || fallback === engine)) {
    throw new Error(`fallbackEngine must be null or another engine (${ENGINES.join(', ')}).`);
  }
  if (engine === 'clone' && !cfg.cloneVoice) throw new Error('engine "clone" needs narrationConfig.cloneVoice, a voice profile name.');
  if (engine === 'ccgen' && !cfg.ccgenVoice) throw new Error('engine "ccgen" needs narrationConfig.ccgenVoice, a voice of CC-Gen-Ultimate.');
  try {
    return { engine, voice: voiceLabel(engine, cfg), ...await runEngine(engine, text, outPath, cfg) };
  } catch (error) {
    if (!fallback) {
      throw new Error(`${engine} narration failed. Repair it or explicitly set fallbackEngine.`, { cause: error });
    }
    console.warn(`[synthesize] ${engine} failed (${error.message}); falling back to ${fallback}.`);
  }
  return { engine: fallback, voice: voiceLabel(fallback, cfg), ...await runEngine(fallback, text, outPath, cfg) };
}

async function disposeKokoro() {
  const worker = kokoroWorker;
  if (!worker) return;
  kokoroWorker = undefined;
  await new Promise((resolve) => {
    if (worker.child.exitCode !== null) {
      resolve();
      return;
    }
    worker.child.once('exit', resolve);
    worker.child.stdin.end();
  });
}

async function disposeClone() {
  const worker = cloneWorker;
  if (!worker) return;
  cloneWorker = undefined;
  await new Promise((resolve) => {
    if (worker.child.exitCode !== null) {
      resolve();
      return;
    }
    worker.child.once('exit', resolve);
    worker.child.stdin.end();
  });
}

async function disposeCcgen() {
  const worker = ccgenWorker;
  if (!worker) return;
  ccgenWorker = undefined;
  await new Promise((resolve) => {
    if (worker.child.exitCode !== null) {
      resolve();
      return;
    }
    worker.child.once('close', resolve);
    worker.child.stdin.end();
  });
}

/** Release the Kokoro, cloning, and ccgen workers and the TinyTTS model after a narration batch completes. */
export async function disposeSynthesizer() {
  await disposeKokoro();
  await disposeClone();
  await disposeCcgen();
  if (tinyTtsInstance) {
    await tinyTtsInstance.dispose();
    tinyTtsInstance = undefined;
  }
}
