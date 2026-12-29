// Movement for film mode ("motion": "film"): easing, pointer paths, camera moves, scroll steps, and typing rhythm.
//
// Everything here is a pure function of its inputs, so the renderer can draw any frame at any time and the self-test
// can check a movement without a browser. Every movement uses the same curve, a quintic ease whose speed and
// acceleration are zero at both ends, so nothing starts or stops hard. Distances are page (CSS) pixels.

import { seededRandom } from './human-cursor.mjs';

export const FILM_FPS = 60;
/** The pointer never moves further than this from one frame to the next, in page pixels. */
export const MAX_POINTER_STEP = 40;
/** Peak speed of `ease`, as a multiple of the average speed. */
const EASE_PEAK = 1.875;
const TYPING = { baseMs: 95, wordMs: 110, punctuationMs: 180 };

/** Pointer look and timing. `size` is the height of the arrow in page pixels, about half as large again as a system arrow. */
export const POINTER_DEFAULTS = { size: 28, minMs: 700, maxMs: 1400, restMs: 500, rippleMs: 480, rippleSize: 62,
  rippleColor: 'rgba(56, 189, 248, 0.75)', pressScale: 0.86, bend: 0.07, fadeMs: 350 };
export const CAMERA_DEFAULTS = { scale: 1.3, moveMs: 1150, holdMs: 2000, leadMs: 350, inner: 0.62, push: 0.025, maxScale: 2.2 };
export const SCROLL_DEFAULTS = { minMs: 800, maxMs: 1500, pixelsPerSecond: 900 };

export const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/** Quintic ease from 0 to 1 with zero speed and zero acceleration at both ends. */
export function ease(t) {
  const x = clamp(t, 0, 1);
  return x * x * x * (10 + x * (6 * x - 15));
}

/** How long a pointer move takes: longer for longer ways, and never faster than MAX_POINTER_STEP per frame. */
export function pointerMs(distance, options = POINTER_DEFAULTS) {
  const byDistance = options.minMs + (options.maxMs - options.minMs) * clamp((distance - 80) / 1000, 0, 1);
  const bySpeed = (distance * 1.04 * EASE_PEAK * 1000) / (MAX_POINTER_STEP * 0.95 * FILM_FPS);
  return Math.round(Math.max(byDistance, bySpeed));
}

/** Plan one pointer move: a light curve from `from` to `to` without overshoot. `at(progress)` gives a point on it. */
export function pointerPath(from, to, random, options = POINTER_DEFAULTS) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy);
  const bend = (random() < 0.5 ? -1 : 1) * (0.5 + random() * 0.5) * Math.min(distance * options.bend, 70);
  const control = distance ? { x: from.x + dx / 2 - (dy / distance) * bend, y: from.y + dy / 2 + (dx / distance) * bend } : from;
  return {
    distance,
    ms: distance < 2 ? 0 : pointerMs(distance, options),
    at(progress) {
      const s = ease(progress);
      return {
        x: (1 - s) ** 2 * from.x + 2 * (1 - s) * s * control.x + s * s * to.x,
        y: (1 - s) ** 2 * from.y + 2 * (1 - s) * s * control.y + s * s * to.y,
      };
    },
  };
}

/**
 * The camera between two views { x, y, scale } at `progress`. The scale changes by equal factors, and the center
 * follows the width of the view, so the point the camera zooms toward stays where it is on screen.
 */
export function cameraBetween(from, to, progress) {
  const s = ease(progress);
  const scale = from.scale * (to.scale / from.scale) ** s;
  const span = 1 / to.scale - 1 / from.scale;
  const share = Math.abs(span) < 1e-6 ? s : (1 / scale - 1 / from.scale) / span;
  return { x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share, scale };
}

const wholeStage = (size) => ({ x: 0, y: 0, ...size });

/**
 * The view of `scale` that shows `point` as near to the middle of `area` as the edges of that area allow. The area is
 * the whole stage of `size`, or the part of it that the camera moves in while the rest stands still.
 */
export function viewOn(point, scale, size, area = wholeStage(size)) {
  const along = (at, start, length, middle) => {
    if (scale <= 1) return middle;
    const end = start + length;
    return clamp(at - (start + length / 2 - middle) / scale, start - (start - middle) / scale, end - (end - middle) / scale);
  };
  return { x: along(point.x, area.x, area.width, size.width / 2), y: along(point.y, area.y, area.height, size.height / 2), scale };
}

/**
 * Follow a pointer target while zoomed in: null while the target stays in the inner part of the picture, else the
 * nearest view that brings it back inside.
 */
export function followView(view, target, size, inner = CAMERA_DEFAULTS.inner, area = wholeStage(size)) {
  if (view.scale <= 1.01) return null;
  const reach = { x: (area.width / view.scale / 2) * inner, y: (area.height / view.scale / 2) * inner };
  // The point of the stage in the middle of the area.
  const middle = { x: view.x + (area.x + area.width / 2 - size.width / 2) / view.scale,
    y: view.y + (area.y + area.height / 2 - size.height / 2) / view.scale };
  const next = viewOn({ x: clamp(middle.x, target.x - reach.x, target.x + reach.x),
    y: clamp(middle.y, target.y - reach.y, target.y + reach.y) }, view.scale, size, area);
  return Math.hypot(next.x - view.x, next.y - view.y) < 2 ? null : next;
}

/** How long a scroll over `distance` pixels takes, and the scrolled share at every frame, from 0 to 1. */
export function scrollPlan(distance, durationMs, options = SCROLL_DEFAULTS, fps = FILM_FPS) {
  const ms = durationMs ?? clamp((Math.abs(distance) / options.pixelsPerSecond) * 1000, options.minMs, options.maxMs);
  const frames = Math.max(2, Math.round((ms * fps) / 1000));
  return { ms: Math.round((frames * 1000) / fps), shares: Array.from({ length: frames }, (_, index) => ease((index + 1) / frames)) };
}

/** When each character of `text` appears, in milliseconds from the first key, as a person types. */
export function typingTimes(text, random = seededRandom(1), options = {}) {
  const { baseMs, wordMs, punctuationMs } = { ...TYPING, ...options };
  let time = 0;
  return [...text].map((character, index, all) => {
    const at = Math.round(time);
    time += baseMs * (0.62 + random() * 0.76);
    if (character === ' ') time += wordMs * (0.5 + random());
    if (/[.,;:!?]/.test(character)) time += punctuationMs * (0.6 + random() * 0.8);
    if (all[index + 1] === character) time -= baseMs * 0.25;
    return at;
  });
}
