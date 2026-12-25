// `studio.mjs clone`: the steps of voice-profile.mjs, one at a time. Each call does one thing and names the next, and
// progress is kept beside the profile, so the user can stop and come back. voice-profile.mjs makes every check: the
// consent sentence with its one-time code, and the match between the consent voice and the reference voice.

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { alignEnvReady } from './align-venv.mjs';
import { CLONE_MODEL_NAMES, cloneInstallState, cloneModel, licenseWarning, resolveCloneModel, voiceProfileDir } from './clone-env.mjs';
import { runtimeScriptsDir } from './npm-env.mjs';
import { CHECK_MODEL, SIZES, checkModelPresent, gigabytes } from './setup.mjs';

const STEPS = 4;
const SECONDS = { reference: 30, consent: 12 };

const progressFile = (profile) => path.join(voiceProfileDir(profile), 'clone-progress.json');
const recordingsDir = (profile) => path.join(voiceProfileDir(profile), 'recordings');

function readJson(file) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

/** The clips the user has given so far; a clip whose file is gone counts as not given. */
function readProgress(profile) {
  return Object.fromEntries(Object.entries(readJson(progressFile(profile)) ?? {}).filter(([, file]) => fs.existsSync(file)));
}

function saveClip(profile, kind, file) {
  fs.writeFileSync(progressFile(profile), `${JSON.stringify({ ...readProgress(profile), [kind]: path.resolve(file) }, null, 2)}\n`);
}

/** Run voice-profile.mjs, passing its messages through; returns its stdout, or throws the reason it gave. */
function voiceProfile(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(runtimeScriptsDir(), 'voice-profile.mjs'), ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let messages = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      output += chunk;
      if (args[0] === 'record') process.stderr.write(chunk);
    });
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      messages += chunk;
      process.stderr.write(chunk);
    });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve(output);
      else reject(Object.assign(new Error(messages.trim().split(/\r?\n/).at(-1)?.replace(/^\[voice\] /, '') || 'The step failed.'), { shown: true }));
    });
  });
}

/** What still has to be downloaded for an engine, including the speech recognition that checks the consent recording. */
export function cloneDownload(model) {
  const { missingMb } = cloneInstallState(model);
  const recognition = (alignEnvReady() ? 0 : SIZES.checkEnvironment) + (checkModelPresent(CHECK_MODEL) ? 0 : SIZES.checkModels[CHECK_MODEL]);
  return missingMb + recognition;
}

/** Refuse a large download until the user has agreed to it. */
export function requireDownloadConsent(model, neededMb, agreed) {
  if (!neededMb || agreed) return;
  const engine = cloneModel(model);
  throw new Error(`${engine.label} first needs about ${gigabytes(neededMb)} of downloads (${engine.license}). `
    + `${engine.gated ? `It also needs a free Hugging Face login and its terms accepted at ${engine.gated}. ` : ''}`
    + 'Ask the user, then run the same command again with --yes.');
}

/** The step a profile has reached, with what to tell the user and the command that does it. */
async function nextStep(profile, command, model, requestedModel) {
  const run = (rest) => `${command} clone ${profile} ${rest}${requestedModel ? ` --model ${requestedModel}` : ''}`;
  const pending = readJson(path.join(voiceProfileDir(profile), 'consent-pending.json'));
  const finished = readJson(path.join(voiceProfileDir(profile), 'profile.json'));
  if (!pending && finished) {
    return { profile, done: true, title: `The voice "${profile}" is ready.`, transcript: finished.reference.transcript,
      tell: ['Compare the transcript with the voice sample, word for word. Cloned speech follows it.',
        `If a word is wrong, run: ${run('--transcript "the exact words"')}`,
        `Hear it: ${command} voices preview ${profile}`],
      next: `${command} config set voice ${profile}` };
  }
  const step = (number, title, tell, next, extra = {}) => ({ profile, done: false, step: number, of: STEPS, title, tell, next, ...extra });
  if (!pending) {
    return step(1, 'Say whose voice this is', [
      'Clone only your own voice, or a voice you have written permission to use. That person records both clips in the next steps.',
      'Use the full name of the person speaking.'], run('--speaker "Full Name"'));
  }
  const clips = readProgress(profile);
  if (!clips.reference) {
    return step(2, 'Record the voice sample', [
      `In a quiet room, ${pending.speaker} reads the passage at a normal pace. It takes about 25 seconds.`,
      `Ask before turning on the microphone. To use a recording made in another app: ${run('--reference "<file>"')}`],
    run('--record reference'), { read: (await voiceProfile(['script'])).trim() });
  }
  if (!clips.consent) {
    return step(3, 'Record the consent', [
      `${pending.speaker} reads the sentence exactly, including the code.`,
      `Ask before turning on the microphone. To use a recording made in another app: ${run('--consent "<file>"')}`],
    run('--record consent'), { read: pending.sentence });
  }
  const neededMb = cloneDownload(model);
  const warning = licenseWarning(model);
  const ready = neededMb ? CLONE_MODEL_NAMES.find((name) => cloneModel(name).commercial && cloneInstallState(name).installed) : null;
  return step(4, 'Check the recordings and create the voice', [
    `Both clips are checked: sound quality, the consent sentence and its code, and that both are the same voice. Engine: ${cloneModel(model).label}.`,
    ...(neededMb ? [`This downloads about ${gigabytes(neededMb)} once. Continue only if the user agrees.`,
      ...(cloneModel(model).gated ? [`The engine needs a free Hugging Face login (hf auth login) and its terms accepted at ${cloneModel(model).gated}.`] : [])] : []),
    ...(ready && ready !== model ? [`${cloneModel(ready).label} is already on this computer. To use it instead, add --model ${ready}.`] : []),
    ...(warning ? [warning] : [])], run(`--create${neededMb ? ' --yes' : ''}`), { downloadMb: neededMb });
}

function requireConsentStep(profile) {
  if (!fs.existsSync(path.join(voiceProfileDir(profile), 'consent-pending.json'))) {
    throw new Error(`Start with whose voice it is: clone ${profile} --speaker "Full Name"`);
  }
}

async function addClip(profile, kind, file) {
  requireConsentStep(profile);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error(`Recording not found: ${file}`);
  saveClip(profile, kind, file);
}

async function recordClip(profile, kind, { seconds, device }) {
  requireConsentStep(profile);
  if (!(kind in SECONDS)) throw new Error('--record takes "reference" (the voice sample) or "consent".');
  const file = path.join(recordingsDir(profile), `${kind}.wav`);
  fs.mkdirSync(recordingsDir(profile), { recursive: true });
  await voiceProfile(['record', file, '--seconds', String(seconds ?? SECONDS[kind]), ...(device ? ['--device', device] : [])]);
  saveClip(profile, kind, file);
}

async function createVoice(profile, model, options) {
  requireConsentStep(profile);
  const clips = readProgress(profile);
  if (!clips.reference || !clips.consent) throw new Error(`Record the ${clips.reference ? 'consent' : 'voice sample'} first: clone ${profile}`);
  requireDownloadConsent(model, cloneDownload(model), options.yes);
  const passed = ['rights', 'evidence', 'transcript'].flatMap((name) => (options[name] ? [`--${name}`, options[name]] : []));
  await voiceProfile(['create', profile, '--clip', clips.reference, '--consent-clip', clips.consent, '--model', model, ...passed,
    ...(options['no-watermark'] ? ['--no-watermark'] : [])]);
  // The profile keeps its own cleaned copies, so the clips recorded here are no longer needed.
  fs.rmSync(recordingsDir(profile), { recursive: true, force: true });
  fs.rmSync(progressFile(profile), { force: true });
}

/** Do the one step the options ask for, if any, and return the step that follows. `command` is how the user runs studio.mjs. */
export async function guideClone(profile, options, command) {
  voiceProfileDir(profile);
  const model = resolveCloneModel({ cloneModel: options.model });
  const actions = ['speaker', 'record', 'reference', 'consent', 'create'].filter((name) => options[name]);
  if (actions.length > 1) throw new Error(`One step at a time: use only one of ${actions.map((name) => `--${name}`).join(' and ')}.`);
  if (options.speaker) {
    await voiceProfile(['consent', profile, '--speaker', options.speaker]);
    // The new sentence has a new code, so an earlier consent recording no longer counts.
    const { consent, ...clips } = readProgress(profile);
    fs.writeFileSync(progressFile(profile), `${JSON.stringify(clips, null, 2)}\n`);
  } else if (options.record) await recordClip(profile, options.record, options);
  else if (options.reference) await addClip(profile, 'reference', options.reference);
  else if (options.consent) await addClip(profile, 'consent', options.consent);
  else if (options.create) await createVoice(profile, model, options);
  else if (options.transcript) await voiceProfile(['transcript', profile, '--transcript', options.transcript]);
  return nextStep(profile, command, model, options.model);
}
