// Narration audio verification. Transcribes every narration clip of one or
// more recording definitions with faster-whisper and compares the words with
// the captions; with --video it also transcribes the finished soundtrack and
// checks the whole script in order, plus each caption's start against where
// it was heard when --srt is given. Words spelled alike but said differently
// (read, record, live) are listed with their phonemes for tense and stress review.
//
// A film table (film.mjs) takes the place of the definitions: its scenes with their recordings from `voices` are checked,
// and what is heard before the first and after the last caption, such as an opening or a song, is left out.
//
// Usage: node verify-narration.mjs <recording.json|table.film.json>... [--video final.mp4] [--srt final.srt]
//   [--model large-v3-turbo] [--max-offset 1.0] [--report report.json] [--no-phonemes] [--report-only]

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { demoVideoHome, projectCacheDir } from './lib/npm-env.mjs';
import { alignEnvironment, ensureAlignEnv } from './lib/align-venv.mjs';
import { parseSrt } from './lib/captions.mjs';
import { extraSounds, readTable } from './lib/film-assemble.mjs';
import { partDefinition, readFlight } from './lib/film-flight.mjs';
import { clipNarration, findVoice, partOf } from './lib/film-voice.mjs';
import { kokoroLanguage, kokoroVenvDir } from './lib/kokoro-env.mjs';
import { readDefinition } from './lib/presets.mjs';
import { venvPython, venvReady } from './lib/python-venv.mjs';
import { narrationFingerprint, withUserDefaults } from './lib/user-config.mjs';
import { narrationLanguage } from './lib/voice-language.mjs';

const scripts = path.dirname(fileURLToPath(import.meta.url));
const VALUE_OPTIONS = new Set(['--video', '--srt', '--model', '--max-offset', '--report']);

function parseArguments(argv) {
  const options = { definitions: [], model: 'large-v3-turbo', maxOffset: 1 };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (VALUE_OPTIONS.has(argument)) {
      const value = argv[++index];
      if (!value) throw new Error(`${argument} requires a value.`);
      const key = argument.slice(2).replace(/-(\w)/g, (_, letter) => letter.toUpperCase());
      options[key] = key === 'maxOffset' ? Number(value) : value;
    } else if (argument === '--no-phonemes') options.noPhonemes = true;
    else if (argument === '--report-only') options.reportOnly = true;
    else options.definitions.push(argument);
  }
  if (!options.definitions.length) throw new Error('Pass at least one recording definition or film table.');
  if (!Number.isFinite(options.maxOffset) || options.maxOffset <= 0) throw new Error('--max-offset must be positive.');
  if (options.srt && !options.video) throw new Error('--srt checks the finished soundtrack; pass --video as well.');
  return options;
}

/** Narrated clips of a definition with their settings, refusing a manifest that no longer matches its definition. */
function loadClips(definitionPath, projectCache) {
  const name = path.basename(definitionPath).replace(/\.recording\.json$/, '');
  const manifestPath = path.join(projectCache, name, 'narration-manifest.json');
  if (!fs.existsSync(manifestPath)) throw new Error(`No narration for ${definitionPath}. Run generate-narration.mjs first.`);
  const { manifest, definitionHash } = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (definitionHash !== narrationFingerprint(definitionPath)) {
    throw new Error(`Narration for ${definitionPath} is stale. Run generate-narration.mjs again.`);
  }
  // The settings the clips were spoken with: a shared file, a preset, and the voice chosen among several count too.
  const { narrationConfig } = JSON.parse(fs.readFileSync(path.join(projectCache, name, 'recording.resolved.json'), 'utf8'));
  const clips = manifest.filter((entry) => entry.narrated)
    .map((entry, index) => ({ name: `${name}#${index}`, audio: entry.audioPath, text: entry.text, spoken: entry.spokenText,
      clone: entry.clone }));
  return { film: false, configs: [narrationConfig], clips };
}

/** Narrated scenes of a film table with the recording each of them uses, and the sounds whose words the table gives. */
function filmScenes(file) {
  const table = readTable(file);
  const clipOf = (name, definition, base, voice) => {
    const { text, spoken } = clipNarration(definition, base);
    if (!text) return [];
    const audio = voice ? table.at(voice) : findVoice(table.voices, name);
    if (!audio) throw new Error(`Scene ${name} has no recording in ${table.voices.join(' or ')}.`);
    return [{ config: definition.narrationConfig, clip: { name, audio, text, spoken } }];
  };
  const soundsOf = (scene) => extraSounds(table, scene).flatMap((sound, index) => {
    const { text } = scene.sounds[index];
    return text ? [{ config: table.narrationConfig, clip: { name: `${scene.id} sound ${index + 1}`,
      audio: partOf(sound.file, sound.fromMs, sound.durationMs, path.join(table.work, 'words')), text, spoken: text } }] : [];
  });
  return table.scenes.flatMap((scene) => [...soundsOf(scene), ...narrated(scene)]);

  function narrated(scene) {
    if (scene.flight) {
      const flight = scene.light ? { parts: [] } : readFlight(table.at(scene.flight));
      return flight.parts.flatMap((part) => clipOf(part.id, partDefinition(flight, part), path.dirname(table.at(scene.flight))));
    }
    const definition = scene.recording ? readDefinition(table.at(scene.recording)) : { steps: [{ narration: scene.narration }] };
    return clipOf(scene.id, definition, path.dirname(table.at(scene.recording) ?? file), scene.voice);
  }
}

/** The clips to check and the narration settings they were made with. */
function readSources(files, projectCache) {
  const sources = files.map((file) => {
    const definition = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!definition.scenes) return loadClips(file, projectCache);
    const scenes = filmScenes(file);
    return { film: true, configs: scenes.map((scene) => scene.config), clips: scenes.map((scene) => scene.clip) };
  });
  return { film: sources.some((source) => source.film), clips: sources.flatMap((source) => source.clips),
    configs: sources.flatMap((source) => source.configs).map((config) => withUserDefaults(config ?? {})) };
}

function runPython(python, script, input, output, env) {
  fs.writeFileSync(input.path, JSON.stringify(input.data, null, 2));
  execFileSync(python, ['-I', path.join(scripts, script), input.path, output], { stdio: 'inherit', env });
  return JSON.parse(fs.readFileSync(output, 'utf8'));
}

function verify(options) {
  const projectCache = projectCacheDir(demoVideoHome());
  const work = path.join(projectCache, 'narration-verification');
  fs.mkdirSync(work, { recursive: true });
  const definitions = options.definitions.map((file) => path.resolve(file));
  const { film, clips, configs } = readSources(definitions, projectCache);
  const languages = [...new Set(configs.map(narrationLanguage))];
  if (languages.length > 1) throw new Error(`Check one language at a time; these definitions speak ${languages.join(' and ')}.`);
  const captions = options.srt ? parseSrt(fs.readFileSync(options.srt, 'utf8')) : null;
  const cues = captions ? captions.map((cue) => ({ text: cue.text, start: cue.start }))
    : clips.map((clip) => ({ text: clip.text, start: null }));
  const { pythonBin } = ensureAlignEnv();
  // Its own folder, because two parts of a video can be checked at the same time.
  const exchange = fs.mkdtempSync(path.join(work, 'run-'));
  process.once('exit', () => fs.rmSync(exchange, { recursive: true, force: true }));
  console.log(`[verify-narration] transcribing ${clips.length} clip(s)${options.video ? ' and the soundtrack' : ''} `
    + `with ${options.model}; the first run downloads the model.`);
  const report = runPython(pythonBin, 'verify-narration.py', {
    path: path.join(exchange, 'request.json'),
    data: { model: options.model, language: languages[0], clips, video: options.video ? path.resolve(options.video) : null, cues,
      window: film && captions?.length ? [captions[0].start - 1, captions.at(-1).end + 1] : null, maxOffset: options.maxOffset, equivalents: Object.assign({}, ...configs.map((cfg) => cfg.asrEquivalents ?? {})) },
  }, path.join(exchange, 'asr-report.json'), alignEnvironment());
  if (options.noPhonemes) report.phonemes = 'skipped';
  else if (venvReady(kokoroVenvDir(), ['kokoro_onnx'])) {
    console.log('[verify-narration] words spelled alike but said differently (espeak-ng phonemes):');
    report.phonemes = runPython(venvPython(kokoroVenvDir()), 'narration-phonemes.py', {
      path: path.join(exchange, 'phoneme-request.json'),
      data: { lang: kokoroLanguage(configs[0]), lines: clips.map(({ name, spoken }) => ({ name, spoken })) },
    }, path.join(exchange, 'phonemes.json'));
  } else report.phonemes = 'unavailable: the Kokoro environment is not installed';
  // Cloned clips also carry the synthesis checks: a voice that drifted from the profile or a take that ran on fails too.
  report.voice = clips.filter((clip) => clip.clone).map(({ name, text, clone }) => ({ name, text, ...clone }));
  const driftedClips = report.voice.filter((clip) => clip.belowFloor || clip.ranOn);
  for (const clip of driftedClips) {
    console.log(`VOICE ${clip.name}: ${clip.ranOn ? 'runs long' : `similarity ${clip.similarity} is under the profile floor`}; `
      + 'resynthesize it (cacheNarration: false) or reword the line.');
  }
  const failedClips = report.clips.filter((clip) => clip.differences.length);
  report.passed = !failedClips.length && !driftedClips.length && report.soundtrack?.passed !== false;
  const reportPath = path.resolve(options.report ?? path.join(work, 'narration-verification.json'));
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(`[verify-narration] ${report.clips.length - failedClips.length} of ${report.clips.length} clip(s) match`
    + `${report.soundtrack ? `; soundtrack ${report.soundtrack.passed ? 'matches' : 'differs'}` : ''}. Report: ${reportPath}`);
  return report.passed;
}

if (process.argv.length < 3 || process.argv.includes('--help')) {
  console.log('Usage: node verify-narration.mjs <recording.json|table.film.json>... [--video final.mp4] [--srt final.srt] '
    + '[--model large-v3-turbo] [--max-offset 1.0] [--report report.json] [--no-phonemes] [--report-only]');
  process.exit(process.argv.includes('--help') ? 0 : 1);
}
const options = parseArguments(process.argv.slice(2));
if (!verify(options) && !options.reportOnly) process.exit(1);
