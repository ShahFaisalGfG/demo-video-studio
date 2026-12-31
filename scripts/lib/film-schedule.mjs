// Film schedule: turns a take, its definition, and a voice into a timeline, and a timeline into the state of any frame.
//
// The voice leads. A step starts at its cue, a phrase of its narration, and everything it does follows from there: the
// scroll, the pointer's way, the rest before the click, the click, and the new page. A step with `arrive` is planned from
// the other end: it sets off early enough to be there when that phrase is spoken. A step that is still busy moves the
// next one back, and the clip holds its last picture for as long as the voice needs. Nothing here touches a browser or a
// file, so a changed cue, pointer, or camera setting only needs a new render of the same take.

import { CAMERA_DEFAULTS, FILM_FPS, POINTER_DEFAULTS, cameraBetween, clamp, ease, followView, pointerPath, typingTimes, viewOn } from './film-motion.mjs';
import { seededRandom } from './human-cursor.mjs';
import { stageParts } from './sharp-capture.mjs';
import { searchUnits, splitWords } from './text-words.mjs';

const TIMING = { firstMs: 350, leadMs: 400, tailMs: 3000, gapMs: 250, holdMs: 500, restMs: 100, mixMs: 180, pageMixMs: 250, spotlightMs: 500, lateMs: 400, offMs: 250 };
const PRESS_MS = 240;
const PRESSES = ['click', 'clickResponse', 'type', 'fill', 'clear', 'select', 'check', 'uncheck', 'upload'];

/** The window bar: `film.bar`, or the `chrome` of a definition written for the other recorder. */
function barSettings(film, chrome) {
  if (film.bar !== undefined) return film.bar === true ? {} : film.bar || null;
  if (!chrome) return null;
  const wanted = { url: chrome.url ?? chrome.title, height: chrome.titleBarHeight, color: chrome.titleBarColor, lights: chrome.trafficLights };
  return Object.fromEntries(Object.entries(wanted).filter(([, value]) => value !== undefined));
}

/**
 * Place the page on the stage, in finished pixels: the window with its margin, round corners, and optional bar. `unit` is
 * the number of finished pixels in one page pixel while the camera shows the whole stage. The `background`, `chrome`,
 * and `stage` of a definition count wherever `film` says nothing. Tall and square videos keep room for a headline and
 * captions; there the camera moves inside the window (`inside`), so the headline stays where it is.
 */
export function filmLayout(definition, viewport) {
  const film = definition.film ?? {};
  const size = film.size ?? definition.outputSize ?? viewport;
  const { background, chrome, band, headline } = stageParts(definition, size);
  const bar = barSettings(film, chrome);
  const barHeight = bar ? bar.height ?? 46 : 0;
  const padding = background?.padding === undefined ? 0.04 : background.padding / (viewport.width + 2 * background.padding);
  const margin = (film.margin ?? (definition.background?.enabled === false ? 0 : padding)) * size.width;
  const room = size.height * (1 - band.top - band.bottom);
  const unit = Math.min((size.width - 2 * margin) / viewport.width, (room - 2 * margin * (room / size.width)) / (viewport.height + barHeight));
  const width = viewport.width * unit;
  const height = (viewport.height + barHeight) * unit;
  const window = { x: (size.width - width) / 2, y: size.height * band.top + (room - height) / 2, width, height };
  const page = { x: window.x, y: window.y + barHeight * unit };
  const within = film.camera?.within ?? (band.top ? 'window' : 'stage');
  return { size, viewport, unit, window, bar, barHeight: barHeight * unit, radius: (film.radius ?? background?.borderRadius ?? 12) * unit, page,
    inside: within === 'window' ? { ...page, width, height: viewport.height * unit } : null, band, headline,
    background: background?.gradient ? { color: background.gradient.from, edge: background.gradient.to }
      : background?.color ? { color: background.color, edge: background.color } : null };
}

/** The definition's step for an entry of the take, branches of an `if` included. */
function stepAt(definition, place) {
  return place.slice(1).reduce((step, key) => step[key], definition.steps[place[0]]);
}

/** Start time of a phrase within timed words, searching from `first`; null when the phrase is not there. */
export function phraseTime(phrase, words, first = 0, last = words.length) {
  const wanted = searchUnits(phrase);
  if (!wanted.length) return null;
  const heard = [];
  words.slice(first, last).forEach((word) => { for (const part of searchUnits(word.text)) heard.push({ part, start: word.start }); });
  const at = heard.findIndex((_, index) => wanted.every((part, offset) => heard[index + offset]?.part === part));
  return at < 0 ? null : heard[at].start * 1000;
}

/** Word times of a voice that has none, by the length of the words. */
function guessWords(text, durationMs) {
  const words = splitWords(text);
  const total = words.reduce((sum, word) => sum + word.length + 1, 0);
  let passed = 0;
  return words.map((word) => {
    const start = (passed / total) * (durationMs / 1000);
    passed += word.length + 1;
    return { text: word, start, end: (passed / total) * (durationMs / 1000) };
  });
}

/**
 * The voice of a clip. `voice` is either { words, durationMs } for one recording of the whole clip, or { parts } with one
 * { durationMs, words } for each narrated step in order. Words carry seconds from the start of their own recording; without them they are estimated.
 */
class Voice {
  constructor(voice, definition, timing) {
    this.timing = timing;
    this.narrated = definition.steps.flatMap((step, index) => (step.narration ? [index] : []));
    this.placed = [];
    this.end = 0;
    if (!voice) return;
    if (voice.parts) {
      if (voice.parts.length !== this.narrated.length) throw new Error(`The definition has ${this.narrated.length} narrated steps, the voice ${voice.parts.length}.`);
      this.parts = voice.parts.map((part, order) => ({ durationMs: part.durationMs,
        words: part.words ?? guessWords(definition.steps[this.narrated[order]].narration, part.durationMs) }));
      return;
    }
    this.whole = { ...voice, words: voice.words ?? guessWords(this.narrated.map((index) => definition.steps[index].narration).join(' '), voice.durationMs) };
    let first = 0;
    this.ranges = this.narrated.map((index) => {
      const count = splitWords(definition.steps[index].narration).length;
      const range = [first, first + count];
      first += count;
      return range;
    });
    if (this.whole.words.length !== first) {
      throw new Error(`The narration has ${first} words, the voice has times for ${this.whole.words.length}.`);
    }
    this.placed.push({ at: timing.leadMs, durationMs: voice.durationMs, part: 0 });
    this.end = timing.leadMs + voice.durationMs;
  }

  /** Where the narration of a step starts, given the earliest time the step can start. */
  start(index, earliest) {
    const order = this.narrated.indexOf(index);
    if (order < 0 || (!this.parts && !this.whole)) return null;
    if (this.whole) return this.timing.leadMs + this.whole.words[this.ranges[order][0]].start * 1000;
    const at = Math.max(order ? this.end + this.timing.gapMs : this.timing.leadMs, earliest);
    this.placed.push({ at, durationMs: this.parts[order].durationMs, part: order });
    this.end = at + this.parts[order].durationMs;
    return at;
  }

  /** Where a phrase of a step's narration is spoken; `at` is that narration's start. */
  phrase(index, phrase, at) {
    const order = this.narrated.indexOf(index);
    const [words, range, offset] = this.whole
      ? [this.whole.words, this.ranges[order] ?? [0], this.timing.leadMs] : [this.parts?.[order]?.words, [0], at];
    if (!words) return null;
    const time = phraseTime(phrase, words, ...range);
    return time === null ? null : offset + time;
  }

  /** Where a step's narration ends. */
  stop(index) {
    const order = this.narrated.indexOf(index);
    if (order < 0) return 0;
    if (!this.whole) return this.end;
    return this.timing.leadMs + this.whole.words[this.ranges[order][1] - 1].end * 1000;
  }
}

/** Collects what happens in a clip, in milliseconds on the frame grid. */
class Timeline {
  constructor(take, definition, options) {
    const film = definition.film ?? {};
    this.fps = options.fps ?? film.fps ?? FILM_FPS;
    this.layout = filmLayout(definition, take.viewport);
    this.pointerStyle = { ...POINTER_DEFAULTS, ...(film.pointer || {}) };
    this.camera = { ...CAMERA_DEFAULTS, ...(film.camera ?? {}) };
    this.random = seededRandom(film.seed ?? 7);
    this.plates = [{ at: 0, plate: 0, mixMs: 0 }];
    this.moves = [];
    this.views = [];
    this.clicks = [];
    this.fades = [];
    this.spotlights = [];
    this.scrolls = [];
    this.warnings = [];
    this.sync = [];
    this.pointer = options.pointerFrom ?? film.pointer?.from ?? { x: take.viewport.width * 0.62, y: take.viewport.height * 0.74 };
    this.origin = this.pointer;
    this.view = this.viewOn(this.middle(), 1);
    this.opening = this.view;
    this.cameraFree = 0;
  }

  middle() {
    return { x: this.layout.size.width / 2, y: this.layout.size.height / 2 };
  }

  onGrid(ms) {
    return (Math.round((ms * this.fps) / 1000) * 1000) / this.fps;
  }

  /** Show a plate from `at`, mixed in over `mixMs`; a mix still running is finished first. */
  show(plate, at, mixMs = 0) {
    const last = this.plates.at(-1);
    if (last.plate === plate) return at;
    const start = this.onGrid(Math.max(at, last.at + last.mixMs));
    this.plates.push({ at: start, plate, mixMs });
    return start + mixMs;
  }

  toStage(point) {
    const { page, unit } = this.layout;
    return { x: page.x + point.x * unit, y: page.y + point.y * unit };
  }

  /** Move the camera to a view; it first holds the view it has for the time that is set. Returns when it arrives. */
  look(view, at, ms = this.camera.moveMs, early = false) {
    if (Math.hypot(view.x - this.view.x, view.y - this.view.y) < 1 && Math.abs(view.scale - this.view.scale) < 0.001) return at;
    const start = this.onGrid(early ? at : Math.max(at, this.cameraFree));
    this.views.push({ at: start, ms, from: this.view, to: view });
    this.view = view;
    this.cameraFree = start + ms + this.camera.holdMs;
    return start + ms;
  }

  /** The view of `scale` on a point of the stage. */
  viewOn(point, scale) {
    return viewOn(point, scale, this.layout.size, this.layout.inside ?? undefined);
  }

  /** The view a camera setting asks for: "page" or "stage" for the whole window, or a scale on a box or point. */
  viewFor(setting, box, point) {
    if (setting === 'page' || setting?.to === 'page') return this.viewOn(this.middle(), 1);
    if (setting?.to === 'stage' && this.layout.inside) throw new Error('The camera moves inside the window here, so it cannot show the whole stage. Set film.camera.within to "stage".');
    if (setting?.to === 'stage') return { ...this.middle(), scale: setting.scale ?? 0.82 };
    const area = setting.box ?? box;
    const center = area ? { x: area.x + area.width / 2, y: area.y + area.height / 2 } : point;
    if (!center) throw new Error('A camera move needs a selector, a box, or "page".');
    const { unit } = this.layout;
    const seen = this.layout.inside ?? this.layout.size;
    const fit = area ? Math.min((seen.width * 0.9) / (area.width * unit), (seen.height * 0.9) / (area.height * unit)) : Infinity;
    // A wide area is shown whole: the camera goes no closer than it fits.
    const scale = clamp(Math.min(setting.scale ?? this.camera.scale, Math.max(1, fit)), 1, this.camera.maxScale);
    return this.viewOn(this.toStage(center), scale);
  }

  /** Move the pointer; returns when it arrives. */
  point(to, at, cursor, box) {
    const path = pointerPath(this.pointer, to, this.random, this.pointerStyle);
    const start = this.onGrid(at);
    const ms = this.onGrid(path.ms);
    this.moves.push({ at: start, ms, path, to, cursor, box });
    this.pointer = to;
    return start + ms;
  }
}

/**
 * The entries of a take, with one for every narrated step that left none, such as an "assert" or an "if" without a
 * branch to follow: its line is still spoken, over the picture that is there.
 */
function entriesOf(take, definition) {
  const entries = [];
  let last = 0;
  definition.steps.forEach((step, index) => {
    const own = take.steps.filter((entry) => entry.place[0] === index);
    entries.push(...(own.length || !step.narration ? own : [{ place: [index], action: step.action, after: last }]));
    last = entries.at(-1)?.after ?? last;
  });
  return entries;
}

/** Plan what one step does from `start`. Returns when the page shows its result. */
function planStep(line, step, entry, start, take, timing) {
  let at = start;
  if (entry.scroll) {
    const frames = entry.scroll.plates.length;
    const from = line.onGrid(at);
    entry.scroll.plates.forEach((plate, index) => { line.plates.push({ at: from + ((index + 1) * entry.scroll.ms) / frames, plate, mixMs: 0 }); });
    line.scrolls.push({ at: from, ms: entry.scroll.ms, distance: entry.scroll.distance });
    at = from + entry.scroll.ms + 150;
  }
  const setting = step.camera ?? (step.zoom > 1 ? { scale: step.zoom } : null);
  const cameraBox = entry.cameraBox ?? entry.box;
  if (['camera', 'zoom'].includes(step.action)) {
    const scale = step.scale ?? (step.action === 'zoom' ? 2 : undefined);
    const wanted = setting ?? (step.to ? { to: step.to, scale } : scale <= 1 ? 'page' : { scale });
    return line.look(line.viewFor(wanted, entry.box, step.x === undefined ? null : { x: step.x, y: step.y }), at, step.duration);
  }
  if (step.action === 'navigate') return line.show(entry.after, at, step.mixMs ?? timing.pageMixMs);
  if (step.action === 'wait') {
    for (const { at: offset, plate } of entry.live ?? []) line.show(plate, at + offset, Math.min(timing.mixMs, 120));
    const shown = line.show(entry.after, at + (entry.live?.at(-1)?.at ?? 0), timing.mixMs);
    return Math.max(shown, step.narration ? 0 : at + (step.ms ?? 1000));
  }
  if (step.action === 'keyboard') return line.show(entry.after, at, step.mixMs ?? (entry.moved ? timing.pageMixMs : timing.mixMs));
  if (!entry.point) {
    // A spotlight comes up while the camera moves in on it.
    if (setting) return Math.max(line.look(line.viewFor(setting, cameraBox), at) - (step.action === 'spotlight' ? line.camera.moveMs * 0.6 : 0), at);
    return line.show(entry.after, at, timing.mixMs);
  }

  const arrives = line.point(entry.point, at, entry.cursor, entry.box);
  let ready = arrives + line.pointerStyle.restMs;
  if (setting) ready = Math.max(ready, line.look(line.viewFor(setting, cameraBox, entry.point), arrives - line.camera.leadMs) + 100);
  else {
    const follow = followView(line.view, line.toStage(entry.point), line.layout.size, line.camera.inner, line.layout.inside ?? undefined);
    // Following starts with the pointer, so the target is in the picture when the pointer gets there.
    if (follow) ready = Math.max(ready, line.look(follow, at, Math.max(line.camera.moveMs * 0.8, arrives - at), true) + 100);
  }
  line.show(entry.hover, arrives - 100, 140);
  const move = line.moves.at(-1);
  if (!PRESSES.includes(step.action)) return Math.max(arrives, ready - line.pointerStyle.restMs);

  const click = line.onGrid(ready);
  line.clicks.push({ at: click, point: entry.point });
  let done = click + 60;
  if (entry.focused !== undefined) done = line.show(entry.focused, done, 80);
  if (entry.typed) {
    const times = entry.rhythm ? typingTimes(entry.rhythm, line.random, step.typing) : [0];
    const first = done + (entry.rhythm ? 350 : 150);
    line.fades.push({ at: first, show: false });
    entry.typed.forEach((plate, index) => { done = line.show(plate, first + times[index]); });
    done += 250;
  }
  const shown = line.show(entry.after, done, step.mixMs ?? (entry.moved ? timing.pageMixMs : timing.mixMs));
  // On the new page the pointer can stand over something else.
  Object.assign(move, { changesAt: shown, cursorAfter: entry.cursorAfter ?? move.cursor });
  return shown;
}

/**
 * Plan a clip. Returns its timeline: plates, pointer moves, camera moves, clicks, spotlights, the place of the voice, the
 * length in frames, when every step sets off and lands (`sync`), and warnings about a step that misses its phrase.
 */
export function scheduleTake(take, definition, options = {}) {
  // How long a step takes shows once it is planned, so the plan is repeated with the times of the one before.
  let spans = [];
  let timeline = planClip(take, definition, options, spans);
  for (let round = 0; round < 3 && timeline.sync.some((entry) => entry.phrase); round += 1) {
    spans = timeline.sync.map((entry) => entry.span);
    timeline = planClip(take, definition, options, spans);
  }
  return timeline;
}

/** One round of the plan. `spans` holds how long each step took in the round before. */
function planClip(take, definition, options, spans) {
  const film = definition.film ?? {};
  const timing = { ...TIMING, ...(film.timing ?? {}), ...(options.leadMs === undefined ? {} : { leadMs: options.leadMs }) };
  const line = new Timeline(take, definition, options);
  const voice = new Voice(options.voice, definition, timing);
  const points = film.pointer !== false && take.steps.some((entry) => entry.point);
  // The first movement may begin before the voice, so that it is there with its first words.
  let busy = Math.min(timing.leadMs, timing.firstMs);
  // When a step with `arrive` may set off: the rest after a step gives way to a phrase, a `hold` in the definition does not.
  let free = busy;
  let spoken = -1;
  let voiceAt = 0;
  let said = -1;
  let open = null;
  let backAt = null;

  if (film.enter) {
    if (line.layout.inside) throw new Error('film.enter moves the whole stage. Set film.camera.within to "stage" to use it here.');
    const ms = film.enter.ms ?? 1800;
    line.opening = { ...line.middle(), scale: film.enter.scale ?? 0.82 };
    line.views.push({ at: 0, ms, from: line.opening, to: line.view });
    line.cameraFree = ms;
  }
  const shortest = 2 * timing.spotlightMs;
  const closeSpotlight = (at) => {
    if (open) open.until = Math.max(at, open.at + shortest);
    open = null;
  };
  /** Nothing of a spotlight may be left when the page under it moves or the pointer sets off. */
  const endSpotlight = (at) => {
    closeSpotlight(at);
    const last = line.spotlights.at(-1);
    if (last) last.until = Math.min(last.until, Math.max(at, last.at + shortest));
  };

  for (const entry of entriesOf(take, definition)) {
    const step = stepAt(definition, entry.place);
    const index = entry.place[0];
    const span = spans[line.sync.length] ?? 0;
    if (index !== spoken) {
      spoken = index;
      // A line spoken by itself waits when its movement needs more time than there is before the phrase.
      const early = step.arrive && voice.parts ? Math.max(0, span - (voice.phrase(index, step.arrive, 0) ?? 0)) : 0;
      voiceAt = voice.start(index, busy + early) ?? busy;
      if (step.narration) said = index;
    }
    if (entry.place.length > 1 && step.narration) line.warnings.push(`step ${index + 1}: a line inside "then" or "else" is not spoken; put it on the "if" step`);
    /** When a phrase is spoken: in this step's narration, or in the last one for a step that has none. */
    const heard = (phrase, name) => {
      const at = voice.phrase(step.narration ? index : said, phrase, voiceAt);
      if (at === null && options.voice) throw new Error(`Step ${index + 1}: the ${name} ${JSON.stringify(phrase)} is not in its narration.`);
      return at;
    };
    if (step.cue !== undefined && step.arrive) throw new Error(`Step ${index + 1}: use "cue" for when it sets off or "arrive" for when it is there, not both.`);
    const phraseAt = step.arrive ? heard(step.arrive, 'phrase') : null;
    let cue = voiceAt;
    if (phraseAt !== null) cue = phraseAt - span;
    else if (typeof step.cue === 'number') cue = voiceAt + step.cue;
    else if (step.cue) cue = heard(step.cue, 'cue') ?? voiceAt;
    if (phraseAt !== null) busy = free;
    const start = Math.max(cue, busy);
    if (options.voice && step.cue !== undefined && start - cue > timing.lateMs) {
      line.warnings.push(`step ${index + 1} starts ${((start - cue) / 1000).toFixed(1)} s after its cue`);
    }
    if (backAt !== null && (entry.point || step.camera || step.zoom || start >= backAt)) {
      const back = line.look(line.viewFor('page'), Math.min(Math.max(backAt, line.cameraFree), Math.max(start, line.cameraFree)));
      busy = Math.max(busy, back);
      backAt = null;
    }
    if (step.action === 'hideCursor' || step.action === 'showCursor') {
      line.fades.push({ at: start, show: step.action === 'showCursor' });
      line.sync.push({ step: index + 1, action: step.action, span: 0, from: start, lands: start });
      continue;
    }
    const spotlight = step.action === 'spotlight' ? step : step.spotlight;
    const shines = spotlight && !spotlight.off;
    if (entry.point || entry.scroll || (spotlight && !shines)) endSpotlight(start);
    // A camera that still holds its view waits; that is no part of how long the step takes.
    const waits = !entry.point && (step.camera || ['camera', 'zoom'].includes(step.action)) ? Math.max(0, line.cameraFree - Math.max(start, busy)) : 0;
    const from = Math.max(start, busy) + waits;
    let done = planStep(line, step, entry, Math.max(start, busy), take, timing);
    if (shines) {
      const at = line.onGrid(done);
      const last = line.spotlights.at(-1);
      const next = { at, box: entry.spotlightBox ?? entry.box, padding: spotlight.padding ?? 10, radius: spotlight.radius ?? 12, dim: spotlight.dim ?? 0.55 };
      // Two spotlights in a row are one that moves on: the page would flash up between them otherwise.
      if (last && !entry.point && !entry.scroll && (open === last || last.until + (last.fixed ? 0 : shortest) > at)) {
        Object.assign(last, { until: at, passed: true });
        next.from = { box: last.box, padding: last.padding, radius: last.radius, dim: last.dim };
      }
      open = next;
      line.spotlights.push(next);
      done += timing.spotlightMs;
      const ends = spotlight.until ? heard(spotlight.until, 'end of the spotlight') : null;
      next.fixed = Boolean(spotlight.ms || ends !== null);
      if (spotlight.ms) closeSpotlight(at + spotlight.ms);
      else if (ends !== null) closeSpotlight(ends);
      else if (step.narration && !spotlight.until) closeSpotlight(voice.stop(index));
    }
    if (step.readySelector && entry.action === 'click' && entry.after === entry.hover) {
      line.warnings.push(`step ${index + 1} changed nothing on the page: its readySelector was already there before the click`);
    }
    line.sync.push({ step: index + 1, action: step.action, phrase: step.arrive, at: phraseAt ?? undefined, span: done - from, from, lands: done });
    if (phraseAt !== null && Math.abs(done - phraseAt) > timing.offMs) {
      const off = ((done - phraseAt) / 1000).toFixed(1);
      line.warnings.push(`step ${index + 1} is there ${off.replace('-', '')} s ${done > phraseAt ? 'after' : 'before'} ${JSON.stringify(step.arrive)}`);
    }
    busy = done + (step.hold ?? (step.action === 'wait' ? 0 : timing.holdMs));
    free = Math.min(busy, done + (step.hold ?? timing.restMs));
    if (step.zoom > 1 && step.zoomOut !== false) backAt = Math.max(line.cameraFree, done + 800);
  }
  if (backAt !== null) busy = Math.max(busy, line.look(line.viewFor('page'), backAt));

  const end = Math.max(busy, voice.end, line.views.at(-1) ? line.views.at(-1).at + line.views.at(-1).ms : 0);
  closeSpotlight(end);
  const frames = Math.max(options.minFrames ?? 1, Math.ceil(((end + timing.tailMs) * line.fps) / 1000));
  const push = film.push ?? (line.views.length ? 0 : line.camera.push);
  return { fps: line.fps, frames, durationMs: (frames * 1000) / line.fps, contentMs: Math.max(busy, voice.end), layout: line.layout,
    plates: line.plates, moves: line.moves, views: line.views, opening: line.opening, clicks: line.clicks, fades: line.fades,
    spotlights: line.spotlights, scrolls: line.scrolls, sync: line.sync, voice: voice.placed, warnings: line.warnings, push,
    pointer: { shown: points, origin: line.origin, end: line.pointer, style: line.pointerStyle }, spotlightMs: timing.spotlightMs,
    light: film.enter?.light ? { color: film.enter.light, ms: film.enter.lightMs ?? film.enter.ms ?? 1800 } : null };
}

/** Index of the last item that has started at `ms`, or -1. */
function lastStarted(items, ms) {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (items[middle].at <= ms + 0.01) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

const inside = (point, box) => box && point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height;

function pointerAt(timeline, ms) {
  const { pointer, moves, clicks, fades } = timeline;
  if (!pointer.shown) return null;
  const index = lastStarted(moves, ms);
  const move = moves[index];
  const position = !move ? pointer.origin : move.ms ? move.path.at((ms - move.at) / move.ms) : move.to;
  const over = move && inside(position, move.box) ? move : inside(position, moves[index - 1]?.box) ? moves[index - 1] : null;
  const click = clicks[lastStarted(clicks, ms)];
  const pressed = click && ms - click.at < PRESS_MS ? Math.sin((Math.PI * (ms - click.at)) / PRESS_MS) : 0;
  // A hidden pointer comes back with its next move.
  const changes = [...fades, ...moves.map(({ at }) => ({ at, show: true }))].filter(({ at }) => at <= ms + 0.01).sort((a, b) => a.at - b.at);
  const last = changes.findLastIndex((change, place) => change.show !== (changes[place - 1]?.show ?? true));
  const share = last < 0 ? 1 : ease((ms - changes[last].at) / pointer.style.fadeMs);
  const cursor = over && ms >= over.changesAt ? over.cursorAfter : over?.cursor;
  return { ...position, cursor: cursor ?? 'default', scale: 1 - (1 - pointer.style.pressScale) * pressed,
    alpha: last < 0 || changes[last].show ? share : 1 - share };
}

/** The camera at `ms`: the running or last move, and the slow push over the whole clip. */
export function cameraAt(timeline, ms) {
  const move = timeline.views[lastStarted(timeline.views, ms)];
  const view = move ? cameraBetween(move.from, move.to, (ms - move.at) / move.ms) : timeline.opening;
  if (!timeline.push) return view;
  const share = 0.5 - Math.cos(Math.PI * clamp(ms / timeline.durationMs, 0, 1)) / 2;
  return { ...view, scale: view.scale * (1 + Math.abs(timeline.push) * (timeline.push > 0 ? share : 1 - share)) };
}

/** A spotlight on its place, or `share` of its way there from the one before it. */
function spotlightAt({ from, box, padding, radius, dim }, share, alpha) {
  const between = (first, last) => (from ? first + (last - first) * share : last);
  const place = Object.fromEntries(['x', 'y', 'width', 'height'].map((side) => [side, between(from?.box[side], box[side])]));
  return { ...place, padding: between(from?.padding, padding), radius: between(from?.radius, radius), dim: between(from?.dim, dim) * alpha };
}

/** Everything the renderer draws in frame `index`. Page positions are in page pixels, the camera in stage pixels. */
export function frameAt(timeline, index) {
  const ms = (index * 1000) / timeline.fps;
  const place = lastStarted(timeline.plates, ms);
  const plate = timeline.plates[place];
  const mix = plate.mixMs ? ease((ms - plate.at) / plate.mixMs) : 1;
  // Exactly at its start a mix still shows the picture before it.
  const shown = mix > 0 ? plate.plate : timeline.plates[place - 1].plate;
  const click = timeline.clicks[lastStarted(timeline.clicks, ms)];
  const { rippleMs } = timeline.pointer.style;
  const spot = timeline.spotlights[lastStarted(timeline.spotlights, ms)];
  const fade = timeline.spotlightMs;
  const spotAlpha = spot ? Math.min(spot.from ? 1 : ease((ms - spot.at) / fade), spot.passed ? 1 : 1 - ease((ms - spot.until + fade) / fade)) : 0;
  return {
    from: mix < 1 ? timeline.plates[place - 1].plate : shown, to: shown, mix: mix < 1 ? mix : 0,
    camera: cameraAt(timeline, ms),
    pointer: pointerAt(timeline, ms),
    ring: timeline.pointer.shown && click && ms - click.at < rippleMs ? { ...click.point, share: (ms - click.at) / rippleMs } : null,
    spotlight: spotAlpha > 0 ? spotlightAt(spot, ease((ms - spot.at) / fade), spotAlpha) : null,
    light: timeline.light ? 1 - ease(ms / timeline.light.ms) : 0,
  };
}
