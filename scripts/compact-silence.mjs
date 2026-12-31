// Plays the silent gaps between captions faster and moves the captions, word times, and chapters along.
//
// Every part begins and ends on a frame, and its sound is cut to exactly the length of its pictures. The captions are
// computed from those lengths, so they stay on the voice however many gaps a video has.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';
import { formatSrt, parseSrt } from './lib/captions.mjs';
import { colorArgs, selectEncoder } from './lib/encoder.mjs';
import { refuseOverwrite, throughPartial } from './lib/media-files.mjs';
import { demoVideoHome, projectCacheDir } from './lib/npm-env.mjs';
import { readChapters, readWords, retimeWords, writeChapters, writeWords } from './lib/word-timings.mjs';

const ffprobePath = ffprobeStatic.path;
const [inputVideo, inputSrt, outputVideo, outputSrt, ...options] = process.argv.slice(2);
if (!inputVideo || !inputSrt || !outputVideo || !outputSrt) {
  console.error(
    'Usage: node compact-silence.mjs <input.mp4> <input.srt> <output.mp4> <output.srt> ' +
    '[--silence-speed 4] [--minimum-gap-ms 500]',
  );
  process.exit(1);
}
for (const output of [outputVideo, outputSrt]) refuseOverwrite(output, [inputVideo, inputSrt]);

function optionValue(name, fallback) {
  const index = options.indexOf(name);
  if (index < 0) return fallback;
  const value = Number(options[index + 1]);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} requires a positive number.`);
  return value;
}

const silenceSpeed = optionValue('--silence-speed', 4);
if (!Number.isInteger(silenceSpeed) || silenceSpeed < 2) {
  throw new Error('--silence-speed must be a whole number of 2 or more; fractional speeds drop frames unevenly and stutter.');
}
const minimumGapSeconds = optionValue('--minimum-gap-ms', 500) / 1000;
const encoderIndex = options.indexOf('--encoder');
const encoder = selectEncoder(encoderIndex < 0 ? 'auto' : options[encoderIndex + 1]);

const cues = parseSrt(fs.readFileSync(inputSrt, 'utf8'));
if (!cues.length) throw new Error(`${inputSrt} contains no captions.`);
const duration = Number(execFileSync(ffprobePath, [
  '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', inputVideo,
]).toString().trim());
if (!Number.isFinite(duration) || duration <= 0) throw new Error('Could not read the input video duration.');
const frameRate = execFileSync(ffprobePath, [
  '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=r_frame_rate', '-of', 'csv=p=0', inputVideo,
]).toString().trim();
if (!/^\d+(\/\d+)?$/.test(frameRate)) throw new Error('Could not read the input frame rate.');
const [numerator, denominator = 1] = frameRate.split('/').map(Number);
const fps = numerator / denominator;
const totalFrames = Math.round(duration * fps);
cues.forEach((cue, index) => {
  if (cue.end > duration + 0.1) throw new Error(`Cue ${index + 1} lies outside the video timeline.`);
});

const segments = [];
let outputFrames = 0;
/**
 * Add the frames from `first` up to `end`. Silent gaps play at a whole-number speed (every second, third, or fourth
 * frame, evenly), never below the minimum visible gap; a gap too short for 2x stays at normal speed.
 */
function addSegment(first, end, narrated) {
  if (end <= first) return;
  const speed = narrated ? 1 : Math.max(1, Math.min(silenceSpeed, Math.floor((end - first) / fps / minimumGapSeconds + 1e-6)));
  const frames = Math.ceil((end - first) / speed);
  segments.push({ first, end, narrated, speed, frames, start: first / fps, stop: end / fps, outputStart: outputFrames / fps });
  outputFrames += frames;
}

let cursor = 0;
for (const cue of cues) {
  const first = Math.max(cursor, Math.floor(cue.start * fps + 1e-6));
  const end = Math.min(totalFrames, Math.max(first, Math.ceil(cue.end * fps - 1e-6)));
  addSegment(cursor, first, false);
  addSegment(first, end, true);
  cursor = Math.max(cursor, end);
}
addSegment(cursor, totalFrames, false);

/** The place of a time of the input in the result, or null outside the video. */
function mapTime(time) {
  const segment = segments.find((candidate) => time >= candidate.start - 0.0005 && time <= candidate.stop + 0.0005);
  return segment ? segment.outputStart + Math.max(0, time - segment.start) / segment.speed : null;
}

const outputSeconds = outputFrames / fps;
const rewritten = cues.map((cue) => ({ text: cue.text, start: mapTime(cue.start) ?? outputSeconds, end: mapTime(cue.end) ?? outputSeconds }))
  .filter((cue) => cue.end > cue.start);

const filterLines = [
  `[0:v]fps=${frameRate},split=${segments.length}${segments.map((_, i) => `[vs${i}]`).join('')}`,
  `[0:a]asplit=${segments.length}${segments.map((_, i) => `[as${i}]`).join('')}`,
];
segments.forEach(({ first, end, start, stop, speed, frames }, index) => {
  const pick = speed > 1 ? `select='not(mod(n,${speed}))',` : '';
  filterLines.push(`[vs${index}]trim=start_frame=${first}:end_frame=${end},${pick}setpts=N/((${frameRate})*TB)[v${index}]`);
  filterLines.push(`[as${index}]atrim=start=${start.toFixed(6)}:end=${stop.toFixed(6)},asetpts=PTS-STARTPTS,atempo=${speed},`
    + `apad=pad_dur=1,atrim=end=${(frames / fps).toFixed(6)},asetpts=PTS-STARTPTS[a${index}]`);
});
filterLines.push(`${segments.map((_, index) => `[v${index}][a${index}]`).join('')}concat=n=${segments.length}:v=1:a=1[joined][aout]`,
  `[joined]fps=${frameRate}[vout]`);

const cacheDir = projectCacheDir(demoVideoHome());
const filterPath = path.join(cacheDir, `compact-silence-${process.pid}.txt`);
fs.writeFileSync(filterPath, filterLines.join(';\n'), 'utf8');
try {
  await throughPartial(outputVideo, (partial) => execFileSync(ffmpegPath, [
    '-hide_banner', '-loglevel', 'error', '-y', '-i', inputVideo,
    '-filter_complex_script', filterPath,
    '-map', '[vout]', '-map', '[aout]',
    ...encoder.args, '-pix_fmt', 'yuv420p', ...colorArgs(inputVideo),
    '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart',
    partial,
  ], { stdio: 'inherit' }));
} finally {
  fs.rmSync(filterPath, { force: true });
}
// The captions follow the finished video, so a failed encode leaves an earlier pair as it was.
fs.mkdirSync(path.dirname(path.resolve(outputSrt)), { recursive: true });
fs.writeFileSync(outputSrt, formatSrt(rewritten), 'utf8');
writeWords(outputSrt, retimeWords(readWords(inputSrt), mapTime));
writeChapters(outputSrt, (readChapters(inputSrt) ?? [])
  .map((chapter) => ({ ...chapter, start: mapTime(Number(chapter.start)) }))
  .filter((chapter) => chapter.start !== null));

console.log(
  `compacted ${duration.toFixed(1)}s to ${outputSeconds.toFixed(1)}s ` +
  `(${segments.filter((segment) => !segment.narrated).length} silent interval(s) at up to ${silenceSpeed}x, ` +
  `encoder=${encoder.name})`,
);
