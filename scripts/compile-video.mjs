// Step 2 of the demo video pipeline.
//
// 1. Runs testreel against the *resolved* recording definition (produced by
//    generate-narration.mjs) to get a polished, cursor-animated, silent MP4.
// 2. Rebuilds the narration audio track by concatenating each narrated clip
//    with silence gaps sized from the manifest, so the track's timeline
//    matches the video's step-by-step timeline.
// 3. Compares the two durations. If either is shorter than the other, pads
//    it (freezes the last video frame / adds trailing silence) instead of
//    truncating. A demo video should never cut off mid-sentence or mid-frame.
// 4. Muxes the two into the final MP4.
//
// Usage: node ~/.demo_video/scripts/compile-video.mjs demo/<name>.recording.json
// Browser resolution is configured before Playwright is loaded so the same
// command works in PowerShell, cmd, Bash, and agent-owned terminals.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import ffmpegPath from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';
import { isCcgenStock } from './lib/ccgen-env.mjs';
import { demoVideoHome, projectCacheDir, browsersDir } from './lib/npm-env.mjs';
import { detectLeadingLoadingMs, findBlankSegments, formatTimestamp } from './lib/video-quality.mjs';
import { colorArgs, frameRate, selectEncoder } from './lib/encoder.mjs';
import { masterAudio } from './lib/audio-mastering.mjs';
import { ensureDeglitchEnv } from './lib/desktop-venv.mjs';
import { watchTestreelFailures } from './lib/testreel-failures.mjs';
import { takeBaseUrl } from './lib/base-url.mjs';
import { concatList, partialPath } from './lib/media-files.mjs';
import { resolveVars } from './lib/variables.mjs';
import { definitionHash } from './lib/presets.mjs';
import { narrationFingerprint } from './lib/user-config.mjs';

const ffprobePath = ffprobeStatic.path;

const expectedBrowsers = browsersDir(demoVideoHome());
process.env.PLAYWRIGHT_BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH ?? expectedBrowsers;
const { ensureAuthState } = await import('./lib/auth-refresh.mjs');

takeBaseUrl();
const inputPath = process.argv[2];
if (!inputPath) {
  console.error('Usage: node compile-video.mjs demo/<name>.recording.json [--base-url <url>] [--reuse-video <verified-silent-video>]');
  process.exit(1);
}
const reuseIndex = process.argv.indexOf('--reuse-video');
const reuseVideoPath = reuseIndex >= 0 ? process.argv[reuseIndex + 1] : null;
if (reuseIndex >= 0 && (!reuseVideoPath || !fs.existsSync(reuseVideoPath))) {
  console.error('--reuse-video requires an existing verified silent video path.');
  process.exit(1);
}

const name = path.basename(inputPath).replace(/\.recording\.json$/, '');
const cacheDir = path.join(projectCacheDir(demoVideoHome()), name);
const resolvedPath = path.join(cacheDir, 'recording.resolved.json');
const manifestPath = path.join(cacheDir, 'narration-manifest.json');

if (!fs.existsSync(resolvedPath) || !fs.existsSync(manifestPath)) {
  console.error(`Missing ${resolvedPath}. Run generate-narration.mjs on ${inputPath} first.`);
  process.exit(1);
}

const resolvedDef = JSON.parse(fs.readFileSync(resolvedPath, 'utf-8'));
const narrationManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
const { manifest, definitionHash: narrationHash } = narrationManifest;
if (narrationHash !== narrationFingerprint(inputPath)) {
  throw new Error('Narration is stale: the definition or your default settings changed since it was made. '
    + 'Run generate-narration.mjs for this definition again.');
}
const desktopCapture = resolvedDef.capture?.type === 'desktop';
const filmMode = resolvedDef.motion === 'film';
if (filmMode && reuseVideoPath) {
  throw new Error('--reuse-video is not for film mode: it keeps the take by itself and fits the picture to the new voice.');
}
if (resolvedDef.quality?.requireEvidence === true) {
  if (!resolvedDef.evidence?.length) {
    throw new Error('quality.requireEvidence is true, but the definition has no "evidence" entries to check. Add some, or remove the setting.');
  }
  const reportPath = path.join(cacheDir, 'evidence-report.json');
  if (!fs.existsSync(reportPath)) {
    throw new Error(`Evidence is required but ${reportPath} is missing. Run verify-steps.mjs first.`);
  }
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  if (!report.passed || report.definitionHash !== definitionHash(inputPath)) {
    throw new Error('Evidence report failed or belongs to a different recording definition. Run verification again.');
  }
  console.log(`[${name}] evidence report passed (${report.evidence.length} item(s)).`);
}

function visualDefinition(value) {
  if (Array.isArray(value)) return value.map(visualDefinition);
  if (!value || typeof value !== 'object') return value;
  const output = {};
  for (const [key, child] of Object.entries(value)) {
    if (['narration', 'spokenNarration', 'narrationConfig', 'chapter'].includes(key)) continue;
    output[key] = visualDefinition(child);
  }
  return output;
}

let automaticReusePath = null;
let visualCachePath = null;
if (!reuseVideoPath && !filmMode && resolvedDef.quality?.cacheVisualCapture === true) {
  const visualHash = crypto.createHash('sha256')
    .update(JSON.stringify(visualDefinition(resolvedDef)))
    .digest('hex')
    .slice(0, 20);
  // Sharp captures cache as Matroska and standard ones as MP4; either may hold this definition's capture.
  visualCachePath = ['.mkv', '.mp4'].map((extension) => path.join(cacheDir, 'visual-cache', visualHash + extension))
    .find((candidate) => fs.existsSync(candidate)) ?? path.join(cacheDir, 'visual-cache', visualHash);
  if (fs.existsSync(visualCachePath)) {
    try {
      if (probeMs(visualCachePath) > 0) automaticReusePath = visualCachePath;
    } catch {
      console.warn(`[${name}] cached visual capture is unreadable; recording a fresh copy.`);
    }
  }
}

function probeMs(file) {
  const out = execFileSync(ffprobePath, [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file,
  ]).toString().trim();
  return Math.round(parseFloat(out) * 1000);
}

function leadingNarrationSilenceMs(entries) {
  let total = 0;
  for (const entry of entries) {
    total += entry.leadSilenceMs ?? 0;
    if (entry.narrated) break;
    total += (entry.durationMs ?? 0) + (entry.trailSilenceMs ?? 0);
  }
  return total;
}

/**
 * Film mode: film the page unless the take still matches, fit the movement to the narration, and draw the clip. The
 * silences of the manifest follow the plan, so the sound track and the captions use the same times.
 */
async function drawFilm() {
  const { takeFor } = await import('./lib/film-assemble.mjs');
  const { checkClip, checkTimeline } = await import('./lib/film-check.mjs');
  const { openFilmRenderer } = await import('./lib/film-render.mjs');
  const { scheduleTake } = await import('./lib/film-schedule.mjs');
  const { take, recorded } = await takeFor(resolvedDef, path.join(cacheDir, 'take'));
  console.log(`[${name}] ${recorded ? 'filmed' : 'reusing the unchanged take:'} ${take.plates.length} pictures.`);
  const narrated = manifest.filter((entry) => entry.narrated);
  const timeline = scheduleTake(take, resolvedDef, narrated.length ? { voice: { parts: narrated } } : {});
  const output = path.join(cacheDir, 'video', `${name}-film.mkv`);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const renderer = await openFilmRenderer(timeline.layout.size);
  try {
    await renderer.clip(take, timeline, resolvedDef.film, output);
  } finally {
    await renderer.close();
  }
  const checks = [checkTimeline(timeline), await checkClip(output, timeline)];
  const problems = [...timeline.warnings, ...checks.flatMap((check) => check.problems)];
  for (const problem of problems) console.warn(`[${name}] ⚠️  ${problem}`);
  if (checks.every((check) => check.passed)) console.log(`[${name}] motion check passed.`);
  let heard = 0;
  let last = null;
  for (const entry of manifest) {
    Object.assign(entry, { leadSilenceMs: 0, trailSilenceMs: 0 });
    if (!entry.narrated) continue;
    entry.leadSilenceMs = Math.round(timeline.voice[narrated.indexOf(entry)].at - heard);
    heard += entry.leadSilenceMs + entry.durationMs;
    last = entry;
  }
  if (last) last.trailSilenceMs = Math.max(0, Math.round(timeline.durationMs - heard));
  fs.writeFileSync(manifestPath, JSON.stringify(narrationManifest, null, 2));
  return output;
}

/** Replace repaint flashes and returning jumps in a capture (opt-in quality.deglitch). */
function removeCaptureGlitches(source) {
  const info = JSON.parse(execFileSync(ffprobePath, ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
    'stream=width,height,r_frame_rate', '-of', 'json', source], { encoding: 'utf8' })).streams[0];
  const output = path.join(cacheDir, 'video', `${name}-deglitched.mp4`);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const python = ensureDeglitchEnv();
  const stats = JSON.parse(execFileSync(python, ['-I', path.join(path.dirname(fileURLToPath(import.meta.url)),
    'deglitch-video.py'), ffmpegPath, source, output, String(info.width), String(info.height), info.r_frame_rate],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim().split('\n').at(-1));
  console.log(`[${name}] replaced ${stats.replaced} glitch frame(s) of ${stats.frames}.`);
  return output;
}

// Preflight checks the target URL before
// spending time launching a browser against it. ---
const targetUrl = resolveVars(resolvedDef.url);
if (!desktopCapture && !filmMode && !reuseVideoPath && !automaticReusePath) {
  await ensureAuthState(resolvedDef);
  try {
    const res = await fetch(targetUrl, { method: 'GET' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch (err) {
    console.error(`[${name}] Could not reach ${targetUrl} (${err.message}).`);
    console.error('Start the dev server (or pass the correct --base-url) before recording.');
    process.exit(1);
  }
}

// 1. Record the silent, cursor-animated video.
// Legacy testreel has no per-step failure hook in its public API. A step whose pre-check
// throws (e.g. a selector that never matches) is logged to stdout as "step N failed: ..."
// and then SKIPPED, and the recording still "succeeds" and produces a video missing
// whatever that step should have shown. Tap stdout during the call so a broken selector
// is a loud, actionable warning instead of a video that looks fine until someone watches
// it closely (see reference.md "Notes & caveats").
const stepFailures = [];
const readinessFailures = [];
const stdoutWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...args) => {
  const text = typeof chunk === 'string' ? chunk : chunk.toString();
  const m = text.match(/step (\d+) failed: (.+)/);
  if (m) stepFailures.push({ step: m[1], message: m[2].split('\n')[0] });
  const ready = text.match(/warning: waitForSelector '([^']+)' failed: (.+)/);
  if (ready) readinessFailures.push({ selector: ready[1], message: ready[2].split('\n')[0] });
  return stdoutWrite(chunk, ...args);
};
// The owned adapter refuses a failed testreel pass itself; this watch also covers the legacy recorder.
const testreelWatch = watchTestreelFailures();

console.log(reuseVideoPath
  ? `[${name}] reusing previously verified silent video ${reuseVideoPath}`
  : automaticReusePath
    ? `[${name}] reusing cached visual capture ${automaticReusePath}`
  : `[${name}] recording with ${filmMode ? 'film mode' : desktopCapture ? 'native desktop adapter' :
    resolvedDef.quality?.recorder === 'testreel-legacy' ? 'legacy testreel' : 'owned browser adapter'}...`);
const videoOutDir = path.join(cacheDir, 'video');
let videoPath = reuseVideoPath ? path.resolve(reuseVideoPath) : automaticReusePath;
const recordedFresh = !videoPath;
try {
  if (!videoPath) {
    if (filmMode) videoPath = await drawFilm();
    else if (desktopCapture) {
      const { recordDesktop } = await import('./lib/desktop-recorder.mjs');
      ({ video: videoPath } = await recordDesktop(resolvedPath, path.join(videoOutDir, `${name}-desktop.mp4`)));
    } else if (resolvedDef.quality?.recorder === 'testreel-legacy') {
      const { record } = await import('testreel');
      ({ video: videoPath } = await record(resolvedPath, { outputDir: videoOutDir }));
    } else {
      const { recordDefinition } = await import('./lib/recorder-adapter.mjs');
      ({ video: videoPath } = await recordDefinition(resolvedPath, { outputDir: videoOutDir }));
    }
  }
} catch (err) {
  process.stdout.write = stdoutWrite;
  testreelWatch.stop();
  // The recorder aborts on the first step that throws. There is no
  // partial output and no per-step recovery hook exposed by its RecordOptions API. The
  // most common cause is a "waitForNetwork" step whose matching response already
  // completed before the listener attached (see the warning generate-narration.mjs prints
  // for every waitForNetwork step); the next most common is a stale/incorrect selector.
  console.error(`[${name}] ✘ recorder aborted: ${err.message}`);
  if (/waitForResponse|waitForNetwork/i.test(err.message)) {
    console.error(
      `[${name}] This looks like a "waitForNetwork" race. The response likely resolved before the ` +
      'listener attached. Replace that step with a plain "wait" (generous fixed duration) and re-run.',
    );
  } else if (/Timeout.*exceeded/i.test(err.message)) {
    console.error(
      `[${name}] This looks like a selector that never became actionable. Re-check it against the live ` +
      'app (never guess selectors) and consider adding an explicit "timeout" on that step.',
    );
  }
  process.exit(1);
}
process.stdout.write = stdoutWrite;
const postProcessingFailures = testreelWatch.stop();
console.log(`[${name}] ${reuseVideoPath || automaticReusePath ? 'using' : 'recorded'} ${videoPath}`);
if (postProcessingFailures.length) {
  for (const failure of postProcessingFailures) console.error(`[${name}] ✘ recorder ${failure}`);
  console.error(`[${name}] Refusing to mux a capture without its cursor, frame, or speed treatment.`);
  process.exit(1);
}
if (readinessFailures.length) {
  for (const failure of readinessFailures) {
    console.error(`[${name}] ✘ initial ready selector '${failure.selector}' failed: ${failure.message}`);
  }
  console.error(`[${name}] Refusing to mux a recording whose target page never became ready. Refresh authentication state or fix the selector, then re-run.`);
  process.exit(1);
}
if (stepFailures.length) {
  console.warn(`[${name}] ⚠️  ${stepFailures.length} legacy step(s) failed and were skipped:`);
  for (const f of stepFailures) console.warn(`   step ${f.step}: ${f.message}`);
  console.warn(`[${name}] Fix the legacy recording definition and run it again. Prefer the owned adapter for strict action failures.`);
  console.error(`[${name}] Refusing to mux a recording with skipped actions.`);
  process.exit(1);
}
if (desktopCapture && resolvedDef.quality?.deglitch === true && !automaticReusePath) {
  videoPath = removeCaptureGlitches(videoPath);
}

// 2. Rebuild the narration track from the manifest.
const silenceDir = path.join(cacheDir, 'silence');
fs.mkdirSync(silenceDir, { recursive: true });

function probeSampleRate(file) {
  return execFileSync(ffprobePath, [
    '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=sample_rate',
    '-of', 'csv=p=0', file,
  ]).toString().trim() || '44100';
}

const firstClip = manifest.find((m) => m.narrated)?.audioPath;
const sampleRate = firstClip ? probeSampleRate(firstClip) : '44100';

let silenceCount = 0;
function makeSilence(ms) {
  if (ms <= 0) return null;
  const file = path.join(silenceDir, `silence-${silenceCount++}.wav`);
  execFileSync(ffmpegPath, [
    '-f', 'lavfi', '-i', `anullsrc=r=${sampleRate}:cl=mono`,
    '-t', (ms / 1000).toFixed(3),
    '-ar', sampleRate, '-ac', '1',
    '-y', file,
  ], { stdio: 'ignore' });
  return file;
}

const concatEntries = [];
for (const entry of manifest) {
  const lead = makeSilence(entry.leadSilenceMs);
  if (lead) concatEntries.push(lead);
  if (entry.narrated) concatEntries.push(entry.audioPath);
  const trail = makeSilence(entry.trailSilenceMs);
  if (trail) concatEntries.push(trail);
}

const listFile = path.join(cacheDir, 'concat-list.txt');
fs.writeFileSync(listFile, concatList(concatEntries));

const trackPath = path.join(cacheDir, 'narration-track.wav');
execFileSync(ffmpegPath, [
  '-f', 'concat', '-safe', '0', '-i', listFile,
  '-ar', sampleRate, '-ac', '1',
  '-y', trackPath,
], { stdio: 'ignore' });

const narrationCfg = resolvedDef.narrationConfig ?? {};
const masteredTrackPath = path.join(cacheDir, 'narration-mastered.wav');
const audioMasteringEnabled = narrationCfg.audioMastering !== false;
if (audioMasteringEnabled) {
  masterAudio(trackPath, masteredTrackPath, sampleRate, narrationCfg);
  console.log(`[${name}] narration mastering applied.`);
}
const finalTrackPath = audioMasteringEnabled ? masteredTrackPath : trackPath;

// --- 3 & 4. Remove captured startup loading, compare durations, pad, and mux. ---
// Playwright starts recording when the browser context is created, before the target page
// finishes its initial navigation. testreel waits for the page before executing step 1, but
// those earlier blank/spinner frames remain in the raw video unless the pipeline removes
// them here. Detection uses central-region edge density rather than pixel color, so it works
// for both light and dark applications. A sharp capture (Matroska) starts once the page is ready and has no such frames,
// so a page that opens almost empty is not taken for one that still loads.
const qualityCfg = resolvedDef.quality ?? {};
const readyAtStart = path.extname(videoPath).toLowerCase() === '.mkv';
const trimLeadingLoading = !filmMode && (qualityCfg.trimLeadingLoading ?? !readyAtStart) !== false;
const explicitTrimMs = qualityCfg.trimLeadingMs;
if (explicitTrimMs !== undefined && (!Number.isFinite(explicitTrimMs) || explicitTrimMs < 0)) {
  throw new Error('quality.trimLeadingMs must be a non-negative number when supplied.');
}
const detectedVideoTrimMs = explicitTrimMs !== undefined
  ? explicitTrimMs
  : trimLeadingLoading
    ? detectLeadingLoadingMs(videoPath, cacheDir, {
      minEdgeAverage: qualityCfg.contentEdgeAverage,
      stableContentMs: qualityCfg.stableContentMs,
      maxSeconds: qualityCfg.maxLeadingScanSeconds,
    })
    : 0;
const audioTrimMs = Math.min(detectedVideoTrimMs, leadingNarrationSilenceMs(manifest));
if (detectedVideoTrimMs > 0) {
  console.log(
    `[${name}] trimming ${(detectedVideoTrimMs / 1000).toFixed(2)}s of captured startup loading ` +
    `and ${(audioTrimMs / 1000).toFixed(2)}s of matching narration lead-in.`,
  );
}

const rawVideoMs = probeMs(videoPath);
const rawAudioMs = probeMs(finalTrackPath);
const videoMs = Math.max(1, rawVideoMs - detectedVideoTrimMs);
const audioMs = Math.max(1, rawAudioMs - audioTrimMs);
const targetMs = Math.max(videoMs, audioMs);
const driftMs = Math.abs(videoMs - audioMs);

console.log(`[${name}] video: ${videoMs}ms | narration: ${audioMs}ms | drift: ${driftMs}ms`);
if (driftMs > 500) {
  console.warn(
    `[${name}] ⚠️  video and narration differ by ${(driftMs / 1000).toFixed(1)}s. ` +
    `Consider tuning "actionOverheadMs" / "bufferMs" in narrationConfig for tighter sync.`,
  );
}

const videoPadSec = ((targetMs - videoMs) / 1000).toFixed(3);
const audioPadSec = ((targetMs - audioMs) / 1000).toFixed(3);

fs.mkdirSync('demo/output', { recursive: true });
const outPath = path.join('demo', 'output', `${name}.mp4`);
// The video gets its name after the checks below, so a rejected one never stands where a good one is expected.
const partial = partialPath(outPath);
const encoder = selectEncoder(resolvedDef.quality?.encoder ?? 'auto');
console.log(`[${name}] final encoder: ${encoder.name}`);
const outputScale = resolvedDef.outputSize
  ? `,scale=${resolvedDef.outputSize.width}:${resolvedDef.outputSize.height}:force_original_aspect_ratio=decrease,` +
    `pad=${resolvedDef.outputSize.width}:${resolvedDef.outputSize.height}:(ow-iw)/2:(oh-ih)/2`
  : '';

// Cloned narration is labelled in the file, and delivery carries the label into every export.
const clonedVoice = manifest.find((entry) => entry.engine === 'clone' || (entry.engine === 'ccgen' && !isCcgenStock(entry.voice)))?.voice;
const disclosure = clonedVoice
  ? ['-metadata', `comment=Narration: synthetic voice ${clonedVoice}, cloned with the speaker's recorded consent`] : [];
execFileSync(ffmpegPath, [
  '-i', videoPath,
  '-i', finalTrackPath,
  '-filter_complex',
  `[0:v]trim=start=${(detectedVideoTrimMs / 1000).toFixed(3)},setpts=PTS-STARTPTS,fps=${frameRate(videoPath)},` +
  `tpad=stop_mode=clone:stop_duration=${videoPadSec}${outputScale}[v];` +
  `[1:a]atrim=start=${(audioTrimMs / 1000).toFixed(3)},asetpts=PTS-STARTPTS,` +
  `apad=pad_dur=${audioPadSec}[a]`,
  '-map', '[v]', '-map', '[a]',
  ...encoder.args, '-pix_fmt', 'yuv420p', ...colorArgs(videoPath),
  '-c:a', 'aac', '-b:a', '192k', ...disclosure, '-movflags', '+faststart',
  '-y', partial,
], { stdio: ['ignore', 'ignore', 'pipe'], maxBuffer: 1 << 28 });

/** Keep a rejected video for a look under a name of its own, and end the run. */
function reject(message) {
  const rejected = path.join('demo', 'output', `${name}.rejected.mp4`);
  fs.renameSync(partial, rejected);
  console.error(`[${name}] ✘ ${message} The rejected video is ${rejected}.`);
  process.exit(1);
}

/** Run one check script on the finished video; its report names the video by its final path. */
function check(script, args, report = null) {
  try {
    execFileSync(process.execPath, [fileURLToPath(new URL(`./${script}`, import.meta.url)), partial, ...args], { stdio: 'inherit' });
  } catch {
    reject(`${script} did not pass; see its messages above.`);
  }
  if (report) fs.writeFileSync(report, JSON.stringify({ ...JSON.parse(fs.readFileSync(report, 'utf8')), video: path.resolve(outPath) }, null, 2));
}

const allowedInternalBlankMs = qualityCfg.allowedInternalBlankMs ?? 2000;
const blankSegments = findBlankSegments(partial, cacheDir, { minimumMs: allowedInternalBlankMs });
if (blankSegments.length) {
  const summary = blankSegments
    .map((segment) => `${formatTimestamp(segment.startMs)}-${formatTimestamp(segment.endMs)}`)
    .join(', ');
  reject(`the video contains ${blankSegments.length} blank/loading interval(s) at least `
    + `${allowedInternalBlankMs}ms long: ${summary}. Split route-changing navigate steps into `
    + 'separate recording parts or fix the readiness/framing steps before delivery.');
}

if (qualityCfg.visualEvidence) {
  const visualEvidencePath = path.resolve(path.dirname(path.resolve(inputPath)), qualityCfg.visualEvidence);
  const visualEvidenceReport = path.join(cacheDir, 'visual-evidence-report.json');
  check('verify-visual-evidence.mjs', [visualEvidencePath, visualEvidenceReport], visualEvidenceReport);
}

if (qualityCfg.semanticEvidence) {
  const semanticEvidencePath = path.resolve(path.dirname(path.resolve(inputPath)), qualityCfg.semanticEvidence);
  const semanticReport = path.join(cacheDir, 'semantic-evidence-report.json');
  check('verify-semantic-evidence.mjs', [semanticEvidencePath, semanticReport], semanticReport);
}

if (qualityCfg.pacingAnalysis === true) {
  const pacingReport = path.join(cacheDir, 'pacing-report.json');
  const pacingArgs = ['', pacingReport];
  if (qualityCfg.pacingSampleSeconds) pacingArgs.push('--sample-seconds', String(qualityCfg.pacingSampleSeconds));
  if (qualityCfg.maxStaticSeconds) pacingArgs.push('--max-static-seconds', String(qualityCfg.maxStaticSeconds));
  check('analyze-pacing.mjs', pacingArgs);
}
fs.renameSync(partial, outPath);

if (recordedFresh && visualCachePath) {
  visualCachePath = visualCachePath.replace(/\.(mkv|mp4)$/, '') + path.extname(videoPath);
  fs.mkdirSync(path.dirname(visualCachePath), { recursive: true });
  fs.copyFileSync(videoPath, visualCachePath);
  console.log(`[${name}] cached visual capture ${visualCachePath}`);
}

fs.writeFileSync(path.join(cacheDir, 'timing.json'), JSON.stringify({
  name,
  videoTrimMs: detectedVideoTrimMs,
  audioTrimMs,
  finalDurationMs: probeMs(outPath),
}, null, 2));

console.log(`[${name}] ✔ final video: ${outPath} (${(probeMs(outPath) / 1000).toFixed(1)}s), blank/loading QA passed`);
