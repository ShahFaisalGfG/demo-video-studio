// Puts pictures over parts of a finished video and re-encodes only the groups of pictures they touch. The video is cut at
// key frames without a new encode, the touched parts are drawn again, and the original sound is copied whole, so it can
// neither shift nor lose its end.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import ffmpegStatic from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';
import { TO_BT709, colorArgs, frameRate, selectEncoder } from './lib/encoder.mjs';
import { concatList, refuseOverwrite, throughPartial } from './lib/media-files.mjs';

function probe(args) {
  return execFileSync(ffprobeStatic.path, ['-v', 'error', ...args], { encoding: 'utf8' }).trim();
}

const videoField = (file, field) => probe(['-select_streams', 'v:0', '-show_entries', `stream=${field}`, '-of', 'csv=p=0', file]);

function countFrames(file) {
  return Number(probe(['-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', file]));
}

/** Times of the key frames, counted from the first picture. */
function keyframes(file) {
  const values = probe(['-select_streams', 'v:0', '-skip_frame', 'nokey', '-show_frames',
    '-show_entries', 'frame=best_effort_timestamp_time', '-of', 'csv=p=0', file])
    .split(/\r?\n/).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  return [...new Set(values.map((value) => value - values[0]))];
}

function windowsFor(patches, keys, total) {
  const windows = patches.map((patch) => {
    const start = Number(patch.start);
    const end = Number(patch.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end > total + 0.05) {
      throw new Error(`Invalid patch interval ${patch.start}-${patch.end}.`);
    }
    const left = keys.filter((value) => value <= start + 0.0001).at(-1) ?? 0;
    const right = keys.find((value) => value >= end - 0.0001) ?? total;
    return { start: left, end: right, patches: [patch] };
  }).sort((left, right) => left.start - right.start);
  const merged = [];
  for (const window of windows) {
    const previous = merged.at(-1);
    if (previous && window.start <= previous.end + 0.001) {
      previous.end = Math.max(previous.end, window.end);
      previous.patches.push(...window.patches);
    } else {
      merged.push(window);
    }
  }
  return merged;
}

/** Cut the pictures of a video at key frames without a new encode. Returns one file per part, in order. */
function splitVideo(input, cuts, fps, folder) {
  // A quarter frame early: "the first key frame from here on" is then always the right one.
  const times = cuts.map((cut) => (cut - 0.25 / fps).toFixed(6)).join(',');
  execFileSync(ffmpegStatic, ['-hide_banner', '-loglevel', 'error', '-i', input, '-map', '0:v:0', '-c', 'copy', '-f', 'segment',
    ...(times ? ['-segment_times', times] : ['-segment_time', '1000000']), '-reset_timestamps', '1', '-segment_format', 'mp4', path.join(folder, 'part-%04d.mp4')]);
  return fs.readdirSync(folder).filter((name) => name.startsWith('part-')).sort().map((name) => path.join(folder, name));
}

function patchPart(part, window, output, encoder, colors, rate) {
  const inputs = window.patches.flatMap((patch) => ['-i', path.resolve(patch.image)]);
  const filters = [`[0:v]setpts=PTS-STARTPTS,fps=${rate}[v0]`];
  window.patches.forEach((patch, index) => {
    const size = patch.width || patch.height ? `${patch.width ?? -1}:${patch.height ?? -1}:` : '';
    filters.push(`[${index + 1}:v]scale=${size}${colors.length ? TO_BT709 : 'flags=bicubic'},format=yuva444p[img${index}]`);
    const from = Math.max(0, Number(patch.start) - window.start).toFixed(6);
    const to = Math.min(window.end - window.start, Number(patch.end) - window.start).toFixed(6);
    filters.push(`[v${index}][img${index}]overlay=${patch.x ?? 0}:${patch.y ?? 0}:enable='gte(t,${from})*lt(t,${to})'[v${index + 1}]`);
  });
  execFileSync(ffmpegStatic, ['-hide_banner', '-loglevel', 'error', '-i', part, ...inputs, '-filter_complex', filters.join(';'),
    '-map', `[v${window.patches.length}]`, '-an', ...encoder.args, '-pix_fmt', 'yuv420p', ...colors, '-y', output]);
}

const [input, patchesPath, output, encoderPreference = 'auto'] = process.argv.slice(2);
if (!input || !patchesPath || !output) {
  console.error('Usage: node patch-video-gop.mjs <input.mp4> <patches.json> <output.mp4> [encoder]');
  process.exit(1);
}
const codec = videoField(input, 'codec_name');
if (codec !== 'h264') throw new Error(`GOP patching requires H.264 input; received ${codec}.`);
const patches = JSON.parse(fs.readFileSync(patchesPath, 'utf8'));
if (!Array.isArray(patches) || patches.length === 0) throw new Error('Patches must be a non-empty array.');
refuseOverwrite(output, [input, ...patches.map((patch) => patch.image)]);
const rate = frameRate(input);
const [numerator, denominator = 1] = rate.split('/').map(Number);
const total = Number(videoField(input, 'duration')) || Number(probe(['-show_entries', 'format=duration', '-of', 'csv=p=0', input]));
const windows = windowsFor(patches, keyframes(input), total);
const encoder = selectEncoder(encoderPreference);
const colors = colorArgs(input);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-video-gop-'));

try {
  const bounds = [...new Set([0, ...windows.flatMap((window) => [window.start, window.end]), total])].sort((a, b) => a - b);
  const parts = splitVideo(input, bounds.slice(1, -1), numerator / denominator, scratch);
  if (parts.length !== bounds.length - 1) throw new Error(`The video was cut into ${parts.length} parts instead of ${bounds.length - 1}.`);
  const finished = parts.map((part, index) => {
    const window = windows.find(({ start }) => start === bounds[index]);
    if (!window) return part;
    const patched = path.join(scratch, `patched-${index}.mp4`);
    patchPart(part, window, patched, encoder, colors, rate);
    return patched;
  });
  const list = path.join(scratch, 'parts.txt');
  fs.writeFileSync(list, concatList(finished, bounds.slice(1).map((bound, index) => bound - bounds[index])));
  await throughPartial(output, (partial) => {
    execFileSync(ffmpegStatic, ['-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-i', input,
      '-map', '0:v:0', '-map', '1:a?', '-map_metadata', '1', '-map_chapters', '1', '-c', 'copy', '-movflags', '+faststart', '-y', partial]);
    const [made, expected] = [countFrames(partial), countFrames(input)];
    if (made !== expected) throw new Error(`The patched video has ${made} frames instead of ${expected}.`);
    const drift = Math.abs(Number(videoField(partial, 'duration')) - total);
    if (drift > 0.1) throw new Error(`Patched duration drifted by ${drift.toFixed(3)}s.`);
  });
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}

const reencodedSeconds = windows.reduce((sum, window) => sum + window.end - window.start, 0);
console.log(`[gop-patch] ${patches.length} overlay(s), ${windows.length} GOP window(s), `
  + `${reencodedSeconds.toFixed(2)}s re-encoded with ${encoder.name}, ${(total - reencodedSeconds).toFixed(2)}s stream-copied.`);
