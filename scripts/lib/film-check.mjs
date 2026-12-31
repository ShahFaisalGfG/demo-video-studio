// Motion check: measures whether a clip moves the way a good camera operator would move it.
//
// The plan is checked frame by frame: every pointer, camera, and scroll movement starts and ends at speed zero, nothing
// jumps, and the pointer stays under its speed limit. The finished video is checked against the plan: all frames are
// there at even distances, no frame is doubled while something moves, no picture jumps, and a slow camera move goes
// between the pixels. A tool that rounds to whole pixels fails the last one; that rounding is what makes text tremble.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import ffmpegPath from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';
import { MAX_POINTER_STEP, ease } from './film-motion.mjs';
import { cameraAt, frameAt } from './film-schedule.mjs';

const run = promisify(execFile);
const BIG = 1 << 29;
/** A movement may cover this share of its way in its first and last frame. */
const SOFT_SHARE = 0.004;
export const TREMBLE_LIMIT = 0.12;

const round = (value, digits = 2) => Number(value.toFixed(digits));

/** Check the steps of one movement: soft at both ends, and no step that breaks the curve. */
function checkSteps(name, steps, limits, problems) {
  const total = steps.reduce((sum, step) => sum + step, 0);
  if (total < 1) return;
  const soft = Math.max(0.35, total * SOFT_SHARE);
  if (steps[0] > soft) problems.push(`${name} starts at ${round(steps[0])} pixels a frame`);
  if (steps.at(-1) > soft) problems.push(`${name} stops at ${round(steps.at(-1))} pixels a frame`);
  const turn = steps.slice(1).reduce((most, step, index) => Math.max(most, Math.abs(step - steps[index])), 0);
  if (turn > Math.max(1, total * limits.turn)) problems.push(`${name} changes its speed by ${round(turn)} pixels between two frames`);
  const most = Math.max(...steps);
  if (limits.most && most > limits.most) problems.push(`${name} moves ${round(most)} pixels in one frame; at most ${limits.most}`);
}

/** How far the camera moves the picture between two frames, in finished pixels, at the edge of the frame. */
function cameraStep(from, to, size) {
  const reach = Math.hypot(size.width, size.height) / 2;
  return Math.hypot(to.x - from.x, to.y - from.y) * to.scale + Math.abs(to.scale / from.scale - 1) * reach;
}

/** Check a timeline without drawing it. Returns { passed, problems, numbers }. */
export function checkTimeline(timeline) {
  const problems = [];
  const { fps, layout: { size } } = timeline;
  const at = (ms) => Math.round((ms * fps) / 1000);
  const frames = Array.from({ length: timeline.frames }, (_, index) => frameAt(timeline, index));
  const numbers = { frames: frames.length, pointerMoves: timeline.moves.filter((move) => move.ms).length, cameraMoves: timeline.views.length,
    scrolls: timeline.scrolls.length, largestPointerStep: 0, largestCameraStep: 0, largestScrollStep: 0 };
  // At 30 frames a second a step is twice as long and just as fast.
  const pace = 60 / fps;
  const between = (first, last, measure) => Array.from({ length: Math.max(0, last - first) }, (_, index) => {
    const [before, after] = [frames[first + index], frames[first + index + 1]];
    return before && after ? measure(before, after) : 0;
  });

  if (timeline.pointer.shown) {
    const step = (before, after) => Math.hypot(after.pointer.x - before.pointer.x, after.pointer.y - before.pointer.y);
    for (const [index, move] of timeline.moves.entries()) {
      const steps = between(at(move.at), at(move.at + move.ms), step);
      checkSteps(`pointer move ${index + 1}`, steps, { turn: 0.02 * pace ** 2, most: MAX_POINTER_STEP * pace }, problems);
    }
    const steps = between(0, frames.length - 1, step);
    numbers.largestPointerStep = round(Math.max(0, ...steps));
    const rest = steps.findIndex((distance, index) => distance > 0.01
      && !timeline.moves.some((move) => index >= at(move.at) - 1 && index <= at(move.at + move.ms)));
    if (rest >= 0) problems.push(`the pointer moves at frame ${rest} outside a planned movement`);
  }

  const cameraSteps = between(0, frames.length - 1, (before, after) => cameraStep(before.camera, after.camera, size));
  numbers.largestCameraStep = round(Math.max(0, ...cameraSteps));
  for (const [index, view] of timeline.views.entries()) {
    checkSteps(`camera move ${index + 1}`, between(at(view.at), at(view.at + view.ms), (before, after) => cameraStep(before.camera, after.camera, size)),
      { turn: 0.02 * pace ** 2 }, problems);
    if (index && view.at < timeline.views[index - 1].at + timeline.views[index - 1].ms) problems.push(`camera move ${index + 1} starts before the one before it has ended`);
  }

  for (const [index, scroll] of timeline.scrolls.entries()) {
    const count = at(scroll.ms);
    const steps = Array.from({ length: count }, (_, frame) => scroll.distance * (ease((frame + 1) / count) - ease(frame / count)));
    numbers.largestScrollStep = round(Math.max(numbers.largestScrollStep, ...steps));
    checkSteps(`scroll ${index + 1}`, steps, { turn: 0.02 * pace ** 2 }, problems);
  }
  return { passed: !problems.length, problems, numbers };
}

async function frameHashes(file) {
  const { stdout } = await run(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-i', file, '-map', '0:v:0', '-f', 'framemd5', '-'],
    { maxBuffer: BIG });
  return stdout.split('\n').filter((line) => line && !line.startsWith('#')).map((line) => line.split(',').at(-1).trim());
}

/** Mean change of brightness from one frame to the next, on a small copy of the picture. */
async function frameChanges(file) {
  const { stdout } = await run(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-i', file, '-map', '0:v:0',
    '-vf', 'scale=640:-2:flags=area,signalstats,metadata=mode=print:key=lavfi.signalstats.YDIF:file=-', '-f', 'null', '-'], { maxBuffer: BIG });
  return [...stdout.matchAll(/YDIF=(\S+)/g)].map((match) => Number(match[1]));
}

async function frameTimes(file) {
  const { stdout } = await run(ffprobeStatic.path, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time',
    '-of', 'csv=p=0', file], { maxBuffer: BIG });
  return stdout.split('\n').map(parseFloat).filter(Number.isFinite).sort((a, b) => a - b);
}

/** Brightness of a small part of the picture for `count` frames from `first`. */
async function patchFrames(file, { x, y, width, height }, first, count, fps) {
  const { stdout } = await run(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-ss', String(Math.max(0, (first - 0.5) / fps)), '-i', file, '-map', '0:v:0',
    '-frames:v', String(count), '-vf', `crop=${width}:${height}:${x}:${y}:exact=1,format=gray`, '-f', 'rawvideo', '-'],
  { encoding: 'buffer', maxBuffer: BIG });
  return Array.from({ length: Math.floor(stdout.length / (width * height)) }, (_, index) => stdout.subarray(index * width * height, (index + 1) * width * height));
}

/** The shift between two pictures of the same patch, between the pixels (least squares on the brightness slopes). */
export function measureShift(before, after, width, height) {
  let [xx, xy, yy, xt, yt] = [0, 0, 0, 0, 0];
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const at = y * width + x;
      const gx = (before[at + 1] - before[at - 1] + after[at + 1] - after[at - 1]) / 4;
      const gy = (before[at + width] - before[at - width] + after[at + width] - after[at - width]) / 4;
      const change = after[at] - before[at];
      xx += gx * gx; xy += gx * gy; yy += gy * gy; xt += gx * change; yt += gy * change;
    }
  }
  const area = xx * yy - xy * xy;
  // A patch without detail in both directions cannot show a shift.
  if (xx < width * height * 0.5 || yy < width * height * 0.5 || area < 1e-3 * xx * yy) return null;
  return { x: -(yy * xt - xy * yt) / area, y: -(xx * yt - xy * xt) / area };
}

/** Stretches of up to a second where only the camera moves, slower than a pixel a frame. */
function slowStretches(timeline) {
  const { size } = timeline.layout;
  const still = (index) => {
    const [a, b] = [frameAt(timeline, index), frameAt(timeline, index + 1)];
    const step = cameraStep(a.camera, b.camera, size);
    return a.to === b.to && !a.mix && !b.mix && !a.ring && !b.ring && !a.spotlight && !b.spotlight && !a.light && !b.light && step > 0.005 && step < 1.2
      && (!a.pointer || Math.hypot(a.pointer.x - b.pointer.x, a.pointer.y - b.pointer.y) < 0.001);
  };
  const found = [];
  let first = null;
  for (let index = 0; index < timeline.frames - 1; index += 1) {
    const ok = still(index);
    if (ok && first === null) first = index;
    if (first !== null && (!ok || index - first >= timeline.fps)) {
      if (index - first >= timeline.fps / 6) found.push({ first, count: index - first });
      first = null;
    }
  }
  // Up to three stretches spread over the clip are enough to see a tool that rounds.
  return found.length <= 3 ? found : [found[0], found[found.length >> 1], found.at(-1)];
}

/**
 * How unevenly the picture follows the planned camera while it moves slowly, in finished pixels. In a zoom the detail of
 * a patch moves a little more or less than its middle; that offset stays the same from frame to frame and does not count.
 */
export async function measureTremble(file, timeline) {
  const { size } = timeline.layout;
  const seen = timeline.layout.inside ?? { x: 0, y: 0, ...size };
  const [width, height] = [Math.round(seen.width / 8) * 2, Math.round(seen.height / 8) * 2];
  let worst = null;
  for (const { first, count } of slowStretches(timeline)) {
    for (const [cx, cy] of [[0.28, 0.3], [0.7, 0.62]]) {
      const patch = { x: Math.round(seen.x + seen.width * cx - width / 2), y: Math.round(seen.y + seen.height * cy - height / 2), width, height };
      const pictures = await patchFrames(file, patch, first, count, timeline.fps);
      const strays = [];
      for (let index = 1; index < pictures.length; index += 1) {
        const shift = measureShift(pictures[index - 1], pictures[index], width, height);
        if (!shift) break;
        const [a, b] = [first + index - 1, first + index].map((frame) => cameraAt(timeline, (frame * 1000) / timeline.fps));
        const point = { x: patch.x + width / 2, y: patch.y + height / 2 };
        const planned = ['x', 'y'].map((axis) => {
          const half = (axis === 'x' ? size.width : size.height) / 2;
          return (a[axis] + (point[axis] - half) / a.scale - b[axis]) * b.scale + half - point[axis];
        });
        strays.push([shift.x - planned[0], shift.y - planned[1]]);
      }
      if (strays.length < 5) continue;
      const usual = [0, 1].map((axis) => strays.reduce((sum, stray) => sum + stray[axis], 0) / strays.length);
      const stray = Math.sqrt(strays.reduce((sum, [x, y]) => sum + (x - usual[0]) ** 2 + (y - usual[1]) ** 2, 0) / strays.length);
      worst = Math.max(worst ?? 0, stray);
    }
  }
  return worst === null ? null : round(worst, 3);
}

/** Check a written clip against its timeline. Returns { passed, problems, numbers }. */
export async function checkClip(file, timeline) {
  const problems = [];
  const [hashes, changes, times] = await Promise.all([frameHashes(file), frameChanges(file), frameTimes(file)]);
  if (hashes.length !== timeline.frames) problems.push(`the video has ${hashes.length} frames, the plan ${timeline.frames}`);
  const gap = times.slice(1).findIndex((time, index) => Math.abs(time - times[index] - 1 / timeline.fps) > 0.0025);
  if (gap >= 0) problems.push(`frames ${gap} and ${gap + 1} are ${round((times[gap + 1] - times[gap]) * 1000, 1)} ms apart`);
  let doubled = 0;
  let largestJump = 0;
  for (let index = 1; index < Math.min(hashes.length, timeline.frames); index += 1) {
    const [a, b] = [frameAt(timeline, index - 1), frameAt(timeline, index)];
    const pointer = a.pointer && b.pointer && b.pointer.alpha > 0.5 ? Math.hypot(a.pointer.x - b.pointer.x, a.pointer.y - b.pointer.y) : 0;
    // Full light covers the picture, so nothing can be seen to move in it.
    if (b.light < 0.7 && (pointer > 0.6 || cameraStep(a.camera, b.camera, timeline.layout.size) > 0.6) && hashes[index] === hashes[index - 1]) doubled += 1;
    const around = [...changes.slice(Math.max(1, index - 5), index), ...changes.slice(index + 1, index + 6)].sort((x, y) => x - y);
    const usual = around[around.length >> 1] ?? 0;
    // A page shown without a mix is a planned change; everything else has to arrive gradually.
    if (a.to === b.to && changes[index] > 2 && changes[index] > usual * 8) largestJump = Math.max(largestJump, changes[index]);
  }
  if (doubled) problems.push(`${doubled} doubled frame(s) while something moves`);
  if (largestJump) problems.push(`the picture jumps (brightness change ${round(largestJump, 1)} in one frame)`);
  const tremble = await measureTremble(file, timeline);
  if (tremble !== null && tremble > TREMBLE_LIMIT) problems.push(`the picture strays ${tremble} pixels from a slow camera move; text trembles (limit ${TREMBLE_LIMIT})`);
  return { passed: !problems.length, problems, numbers: { frames: hashes.length, doubled, tremble } };
}
