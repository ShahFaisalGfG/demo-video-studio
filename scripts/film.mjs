// Film mode: recordings that are filmed once and moved afterwards, and whole videos built from a table of scenes.
//
//   node film.mjs capture <name.recording.json> [--takes <folder>]        film the page; keeps an unchanged take
//   node film.mjs render  <name.recording.json> [--takes <folder>] [--voice <file>] [--output <file.mp4>] [--draft]
//   node film.mjs voice   <table.json> [--voices <folder>] [--only <scene,...>]   speak the draft voice of every scene
//   node film.mjs build   <table.json> [--voices <folder>[,<folder>]] [--only <scene,...>] [--record <scene,...>] [--draft] [--output <file.mp4>]
//   node film.mjs plan    <table.json> [--voices <folder>[,<folder>]] [--steps] [--captions]   lengths, warnings, captions, without drawing
//   node film.mjs check   <name.recording.json> <video> [--takes <folder>] [--voice <file>]   the motion check
//
// --base-url <url> sets DEMO_BASE_URL for the definitions, as in the other steps. See references/film.md.

import path from 'node:path';
import { parseArgs } from 'node:util';
import { takeBaseUrl } from './lib/base-url.mjs';
import { browsersDir, demoVideoHome } from './lib/npm-env.mjs';

process.env.PLAYWRIGHT_BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH ?? browsersDir(demoVideoHome());
const { buildVideo, captionCues, planVideo, readTable, sceneDefinition, takeFor } = await import('./lib/film-assemble.mjs');
const { isFilm } = await import('./lib/film-capture.mjs');
const { checkClip, checkTimeline } = await import('./lib/film-check.mjs');
const { scheduleTake } = await import('./lib/film-schedule.mjs');
const { clipNarration, readVoice, speakClip } = await import('./lib/film-voice.mjs');
const { throughPartial } = await import('./lib/media-files.mjs');
const { partDefinition, readFlight } = await import('./lib/film-flight.mjs');
const { openFilmRenderer } = await import('./lib/film-render.mjs');
const { readDefinition } = await import('./lib/presets.mjs');
const { withUserDefaults } = await import('./lib/user-config.mjs');
const { disposeSynthesizer } = await import('./lib/synthesize.mjs');

takeBaseUrl();
const { values, positionals: [command, file, video] } = parseArgs({ allowPositionals: true, options: {
  takes: { type: 'string' }, voice: { type: 'string' }, voices: { type: 'string' }, output: { type: 'string' },
  only: { type: 'string' }, record: { type: 'string' }, draft: { type: 'boolean' }, steps: { type: 'boolean' }, captions: { type: 'boolean' }, help: { type: 'boolean' } } });
const listed = (value) => value?.split(',').map((entry) => entry.trim()).filter(Boolean);
const seconds = (frames, fps) => (frames / fps).toFixed(1);

/** A single recording: its definition, its name, and its take, filmed when needed. */
async function openRecording(record = false) {
  const definition = readDefinition(file);
  if (!isFilm(definition)) throw new Error(`${file} needs "motion": "film". Without it, use record-video.mjs or compile-video.mjs.`);
  if (values.draft) definition.film = { ...definition.film, fps: 30 };
  const name = path.basename(file).replace(/\.recording\.json$/, '');
  const { take, recorded } = await takeFor(definition, path.join(values.takes ?? path.join('demo', 'captures'), name), { record });
  console.log(`[film] ${name}: ${recorded ? 'filmed' : 'unchanged take'}, ${take.plates.length} pictures at ${take.size.width}x${take.size.height}`);
  const voice = values.voice ? readVoice(values.voice, clipNarration(definition, path.dirname(path.resolve(file))).text, path.join(take.directory, 'words')) : undefined;
  return { definition, name, take, timeline: scheduleTake(take, definition, { voice }) };
}

function report(result) {
  for (const problem of result.problems) console.error(`[film] problem: ${problem}`);
  console.log(`[film] ${result.passed ? 'motion check passed' : 'motion check failed'}: ${JSON.stringify(result.numbers)}`);
  if (!result.passed) process.exitCode = 1;
}

/** When every step sets off and lands, and the word it lands on, in seconds of its clip. */
function printSteps(timeline) {
  const time = (ms) => (ms / 1000).toFixed(2).padStart(6);
  for (const { step, action, from, lands, phrase, at } of timeline?.sync ?? []) {
    console.log(`${' '.repeat(12)}step ${String(step).padEnd(3)}${action.padEnd(10)}${time(from)} -> ${time(lands)}${phrase ? `  ${JSON.stringify(phrase)} at ${time(at).trim()}` : ''}`);
  }
}

const commands = {
  async capture() { await openRecording(true); },
  async render() {
    const { definition, name, take, timeline } = await openRecording();
    const output = path.resolve(values.output ?? path.join('demo', 'output', `${name}.mp4`));
    report(checkTimeline(timeline));
    const renderer = await openFilmRenderer(timeline.layout.size);
    try {
      await throughPartial(output, (partial) => renderer.clip(take, timeline, definition.film, partial, { crf: 16, preset: 'medium' }));
    } finally {
      await renderer.close();
    }
    report(await checkClip(output, timeline));
    console.log(`[film] ${output} (${seconds(timeline.frames, timeline.fps)} s, silent)`);
  },
  async check() {
    const { timeline } = await openRecording();
    report(checkTimeline(timeline));
    if (video) report(await checkClip(video, timeline));
  },
  async voice() {
    const table = readTable(file, { voices: listed(values.voices) });
    const only = listed(values.only);
    try {
      for (const scene of table.scenes) {
        if (only && !only.includes(scene.id)) continue;
        if (scene.kind === 'flight' && !scene.light) {
          const flight = readFlight(table.at(scene.flight));
          for (const part of flight.parts.filter((item) => item.narration)) {
            const definition = partDefinition(flight, part);
            definition.narrationConfig = withUserDefaults({ ...table.narrationConfig, ...definition.narrationConfig });
            const spoken = await speakClip(definition, part.id, table.voices.at(-1), path.dirname(table.at(scene.flight)));
            console.log(`[film] ${part.id}: ${spoken.kept ? 'kept' : 'spoken'} ${spoken.file}`);
          }
        }
        if (scene.kind !== 'recording') continue;
        const definition = sceneDefinition(table, scene);
        definition.narrationConfig = withUserDefaults({ ...table.narrationConfig, ...definition.narrationConfig });
        const base = path.dirname(table.at(scene.recording));
        if (!clipNarration(definition, base).text) continue;
        const spoken = await speakClip(definition, scene.id, table.voices.at(-1), base);
        console.log(`[film] ${scene.id}: ${spoken.kept ? 'kept' : 'spoken'} ${spoken.file}`);
      }
    } finally {
      await disposeSynthesizer();
    }
  },
  async plan() {
    const table = readTable(file, { voices: listed(values.voices), draft: values.draft });
    const plan = await planVideo(table);
    for (const scene of plan.scenes) {
      console.log(`${seconds(scene.start, plan.fps).padStart(7)}  ${seconds(scene.frames, plan.fps).padStart(6)} s  ${scene.id.padEnd(14)} ${scene.warnings.join('; ')}`);
      if (values.steps) printSteps(scene.timeline);
      if (values.steps) for (const stop of scene.plan?.voice?.length ? scene.plan.stops : []) {
        const light = scene.plan.lights[stop.light];
        console.log(`${' '.repeat(12)}${light.name}: opens ${(stop.open / 1000).toFixed(2)}, ${light.steps.map((step, index) => `${step.text.replace('\n', ' ')} ${(stop.lands[index] / 1000).toFixed(2)}`).join(', ')}`);
      }
    }
    if (values.captions) for (const cue of captionCues(table, plan).cues) console.log(`${cue.start.toFixed(2).padStart(7)} -> ${cue.end.toFixed(2).padStart(7)}  ${cue.text.replace('\n', ' / ')}`);
    console.log(`${seconds(plan.frames, plan.fps)} s in ${plan.scenes.length} scenes`);
  },
  async build() {
    const table = readTable(file, { voices: listed(values.voices), draft: values.draft, output: values.output });
    const built = await buildVideo(table, { only: listed(values.only), record: listed(values.record) });
    const warned = built.scenes.filter((scene) => scene.warnings.length);
    for (const scene of warned) console.warn(`[film] look at ${scene.id}: ${scene.warnings.join('; ')}`);
    const failed = built.scenes.filter((scene) => scene.problems?.length).map((scene) => scene.id);
    if (failed.length) {
      console.error(`[film] the motion check failed for ${failed.join(', ')}`);
      process.exitCode = 1;
    }
    if (built.output) console.log(`[film] ${built.output} (${seconds(built.frames, built.fps)} s, ${built.scenes.length} scenes, ${built.words} timed words)`);
  },
};

if (values.help || !commands[command] || !file) {
  console.log('Usage: node film.mjs capture|render|check <name.recording.json> ... | voice|plan|build <table.json> ...\nSee the first lines of film.mjs and references/film.md.');
  process.exitCode = values.help ? 0 : 1;
} else {
  try {
    await commands[command]();
  } catch (error) {
    console.error(`[film] ${error.message}`);
    process.exitCode = 1;
  }
}
