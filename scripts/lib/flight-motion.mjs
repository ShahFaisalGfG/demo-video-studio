// The world of a flight scene and the camera that flies through it: where every light and step stands, the line that joins
// them, and the camera at any time. Pure functions without imports from Node, used by the planner, the page that draws,
// and the self-test. Lengths are world units: at a stop the picture is about 10.2 by 5.7 of them.

import { clamp, ease } from './film-ease.mjs';

export const VIEW = { fov: 32, distance: 10, wide: 43 };
const RAD = Math.PI / 180;
/** Points of a picture for one unit at a distance of one. A picture less wide than 16:9 shows the same width, and more above and below. */
export const zoomOf = ({ width, height }) => Math.min(height, (width * 9) / 16) / 2 / Math.tan((VIEW.fov / 2) * RAD);
/** Where a light stands in its own picture, and the row its steps stand in. */
export const LIGHT = [-3.25, 0.36, 0];
export const STATION = { left: -1.02, right: 3.86, y: -0.55, radius: 0.45 };

export const add = (a, b, by = 1) => [a[0] + b[0] * by, a[1] + b[1] * by, a[2] + b[2] * by];
export const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const span = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);

/** The directions of a camera that looks along `forward`, turned by `yaw` and `pitch` and rolled, all in degrees. */
export function basis(yaw, pitch, roll = 0) {
  const [cy, sy, cp, sp] = [Math.cos(yaw * RAD), Math.sin(yaw * RAD), Math.cos(pitch * RAD), Math.sin(pitch * RAD)];
  const forward = [-sy * cp, sp, -cy * cp];
  const flat = [cy, 0, -sy];
  const tall = [flat[1] * forward[2] - flat[2] * forward[1], flat[2] * forward[0] - flat[0] * forward[2], flat[0] * forward[1] - flat[1] * forward[0]];
  const [cr, sr] = [Math.cos(roll * RAD), Math.sin(roll * RAD)];
  return { forward, right: add([flat[0] * cr, flat[1] * cr, flat[2] * cr], tall, sr), up: add([tall[0] * cr, tall[1] * cr, tall[2] * cr], flat, -sr) };
}

/** A point of a light's own picture in the world. */
export function inWorld(place, [x, y, z = 0]) {
  const { right, up, forward } = place.axes;
  return add(add(add(place.center, right, x), up, y), forward, -z);
}

/** Whether a line passes through the names under the steps of a picture. */
export function crossesNames(place, points) {
  const { right, up } = place.axes;
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return points.some((point) => {
    const way = add(point, place.center, -1);
    const [x, y] = [dot(way, right), dot(way, up)];
    return x > -2.4 && x < 4.8 && y > -2.6 && y < -1.05;
  });
}

/** Points along a curve that leaves `a` toward `ta` and reaches `b` from `tb`. */
function curve(a, ta, tb, b, count) {
  return Array.from({ length: count + 1 }, (_, index) => {
    const t = index / count;
    const [u, uu, tt] = [1 - t, (1 - t) ** 2, t * t];
    return [0, 1, 2].map((axis) => uu * u * a[axis] + 3 * uu * t * ta[axis] + 3 * u * tt * tb[axis] + tt * t * b[axis]);
  });
}

/** Every light on its ring, seen from its own side, with its steps in a row that swings toward the camera and back. */
export function placeLights(lights) {
  return lights.map((light, index) => {
    const angle = (162 - (360 / lights.length) * index) * RAD;
    const yaw = 12 * Math.sin(index * 2.1 + 0.6);
    const pitch = 6 * Math.cos(index * 1.7);
    const place = { yaw, pitch, axes: basis(yaw, pitch), center: [15.5 * Math.cos(angle), 8.4 * Math.sin(angle), 3.2 * Math.sin(index * 2.4)] };
    const count = light.steps.length;
    const { left, right, y } = STATION;
    const inset = count < 4 ? 0.45 : 0;
    place.light = inWorld(place, LIGHT);
    place.stations = light.steps.map((_, step) => {
      const share = count > 1 ? step / (count - 1) : 0.5;
      return inWorld(place, [left + inset + (right - left - 2 * inset) * share, y + (step % 2 ? 0.13 : -0.07), step % 2 ? -0.3 : 0.3]);
    });
    return place;
  });
}

/**
 * The line through the whole world in pieces, each { points, from, to }: from the middle to the first light, along its
 * steps, on to the next light. A piece draws itself between its two times.
 */
export function linePieces(plan, places) {
  const pieces = [];
  const piece = (points, from, to, kind) => pieces.push({ points, from, to, kind });
  let end = [0, 0, 0];
  let leave = null;
  let last = null;
  plan.stops.forEach((stop, index) => {
    const place = places[stop.light];
    const { right, up } = place.axes;
    const reach = span(end, place.light) * 0.4;
    // A line that comes from the right would cross the steps, so it passes below the picture and comes in from the left.
    const under = [0, 1, 2].reduce((sum, axis) => sum + (end[axis] - place.light[axis]) * right[axis], 0) > 0;
    const out = leave ? add(end, leave, reach * (under ? 0.5 : 1)) : mix(end, place.light, 0.2);
    const corner = [7.6, -4.7];
    const over = inWorld(place, [corner[0] + 5, corner[1] + 1.75]);
    let first = curve(end, out, over, inWorld(place, corner), 45);
    if (under && last && crossesNames(last, first)) {
      // The way back would cross the names of the picture it leaves, so it turns outside of it and goes on below.
      const turn = inWorld(last, [4.2, -4.4]);
      first = [...curve(end, add(end, leave, 2.9), inWorld(last, [7.4, -4.4]), turn, 30), ...curve(turn, inWorld(last, [-1, -4.4]), over, inWorld(place, corner), 45).slice(1)];
    }
    const way = under ? [...first,
      ...curve(inWorld(place, corner), inWorld(place, [corner[0] - 6, corner[1] - 2.1]), inWorld(place, [LIGHT[0] - 2.3, LIGHT[1] - 5]), place.light, 45).slice(1)]
      : curve(end, out, add(add(place.light, right, -reach), up, 1.5), place.light, 90);
    piece(way,
      stop.flight.at + stop.flight.ms * 0.05, stop.flight.at + stop.flight.ms * 0.9, 'way');
    let before = place.light;
    place.stations.forEach((station, step) => {
      const land = stop.lands[step];
      const start = step ? add(before, right, STATION.radius) : add(add(before, right, 0.55), up, -0.75);
      const stopAt = add(station, right, -STATION.radius);
      const bow = step ? 0.55 : 0.9;
      piece(curve(start, step ? add(start, right, bow) : add(add(start, right, 0.35), up, -0.35), add(stopAt, right, -bow), stopAt, 26),
        Math.max(land - 620, (step ? stop.lands[step - 1] : stop.open) + 60), land, 'step');
      before = station;
    });
    end = add(before, right, STATION.radius);
    leave = right;
    last = place;
    if (index === plan.stops.length - 1) leave = null;
  });
  return pieces;
}

/**
 * The lines that run into the light in the middle when a flight closes: from every light, and from two places between
 * neighbours, each on a curve that swings toward the camera.
 */
export function meetingLines(places) {
  const count = places.length * 3;
  return Array.from({ length: count }, (_, index) => {
    const [a, b] = [places[Math.floor(index / 3)].light, places[(Math.floor(index / 3) + 1) % places.length].light];
    const part = (index % 3) / 3;
    const from = add(mix(a, b, part), mix(a, b, 0.5), 0.13 * Math.sin(Math.PI * part));
    const lift = 2.4 + 1.6 * Math.sin(index * 2.6);
    const side = [-from[1] * 0.1, from[0] * 0.1, 0];
    return { points: curve(from, add(add(from, from, -0.3), side, 1.6), [from[0] * 0.2 + side[0], from[1] * 0.2 + side[1], lift], [0, 0, 0], 48),
      wait: ((index * 7) % count) / count };
  });
}

/** The camera of a shot, `seconds` after it got there; it never rests. */
function pose(shot, places, seconds) {
  if (shot.kind === 'window') return { focus: [0, 0, 0], yaw: 0, pitch: 0, roll: 0, distance: shot.distance };
  if (shot.kind === 'wide') {
    return { focus: [0, 0, 0], yaw: -5 + 1.6 * seconds, pitch: -4 + 0.5 * seconds, roll: 0, distance: VIEW.wide * (1.02 - 0.012 * seconds) };
  }
  if (shot.kind === 'middle') return { focus: [0, 0, 0], yaw: -1.5 + 0.8 * seconds, pitch: 0, roll: 0, distance: 15 * Math.exp(-0.16 * seconds) };
  const place = places[shot.light];
  return { focus: place.center, yaw: place.yaw - 3.2 + 0.85 * seconds, pitch: place.pitch + 1 - 0.3 * seconds, roll: 0, distance: VIEW.distance * (1.05 - 0.011 * seconds) };
}

/** The camera at a time: the shot it is in, or its way from the shot before, which swings out and banks. */
export function cameraAt(plan, places, ms) {
  let index = plan.shots.length - 1;
  while (index > 0 && plan.shots[index].at > ms) index -= 1;
  const shot = plan.shots[index];
  const own = pose(shot, places, (ms - shot.at - shot.ms) / 1000);
  if (!index || ms >= shot.at + shot.ms) return own;
  const last = plan.shots[index - 1];
  const from = pose(last, places, (ms - last.at - last.ms) / 1000);
  const share = ease((ms - shot.at) / shot.ms);
  const swing = Math.sin(Math.PI * share) ** 2;
  const near = shot.kind === 'light' && last.kind === 'light';
  const turn = Math.sign(own.focus[0] - from.focus[0]) || 1;
  const between = (a, b) => a + (b - a) * share;
  return { focus: mix(from.focus, own.focus, last.kind === 'window' ? share : ease(share * 0.35 + 0.65 * (ms - shot.at) / shot.ms)), yaw: between(from.yaw, own.yaw) - turn * swing * (near ? 9 : 4),
    pitch: between(from.pitch, own.pitch), roll: -turn * swing * (near ? 7 : 3),
    distance: Math.exp(between(Math.log(from.distance), Math.log(own.distance))) * (1 + (near ? 0.55 : 0) * swing) };
}

/** Place and directions of the eye of a camera. */
export function eyeOf(camera) {
  const axes = basis(camera.yaw, camera.pitch, camera.roll);
  return { ...axes, at: add(camera.focus, axes.forward, -camera.distance) };
}

/** Where a world point falls on a picture of `size`: { x, y, depth }, with y downwards. */
export function onPicture(eye, point, size) {
  const way = add(point, eye.at, -1);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const depth = dot(way, eye.forward);
  const zoom = zoomOf(size);
  return { x: size.width / 2 + (dot(way, eye.right) / depth) * zoom, y: size.height / 2 - (dot(way, eye.up) / depth) * zoom, depth };
}

export { clamp, ease };
