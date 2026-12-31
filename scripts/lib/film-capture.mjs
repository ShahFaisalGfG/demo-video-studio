// Film capture: the page as sharp still pictures ("plates") and a log of what happens on it.
//
// Film mode records a page once and moves everything afterwards. The recorder films no pointer and no zoom. It walks
// through the steps, waits off camera until the page is settled, and keeps one lossless picture per state: before a
// step, with the pointer on the target, after the action, one per typed character, and one per frame of an eased
// scroll. The log (take.json) holds the place and size of every target, so film-schedule.mjs can plan the pointer, the
// camera, and the timing later, and change them without a new recording. Loading states never reach the video.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { installCursorStyle } from './human-cursor.mjs';
import { scrollPlan } from './film-motion.mjs';
import { withLock } from './media-files.mjs';
import { applyRecordingPreset } from './presets.mjs';
import { assertStep, conditionMatches, contextOptions, openTarget, prepareState, waitBeforeStep } from './recorder-adapter.mjs';
import { locatorText, resolveVars } from './variables.mjs';

const TAKE_VERSION = 2;
/** Elements that mean the page is still loading; `film.loading` adds the app's own. */
const LOADING = ['[aria-busy="true"]', '[role="progressbar"]:not([aria-valuenow])'];
const CAPTURE_KEYS = ['action', 'selector', 'text', 'key', 'url', 'at', 'to', 'x', 'y', 'files', 'visualSelector', 'value', 'kind',
  'equals', 'min', 'max', 'condition', 'then', 'else', 'waitFor', 'readySelector', 'urlPattern', 'method', 'status', 'paste', 'live',
  'clear', 'duration', 'box', 'reveal', 'margin', 'align', 'scrollMs'];
const DEFINITION_KEYS = ['url', 'viewport', 'colorScheme', 'locale', 'timezoneId', 'setup', 'localStorage', 'cookies', 'headers',
  'waitForSelector', 'storageState'];
/** What a folder of a take holds; a folder with anything else in it is not one and is never replaced. */
const TAKE_FILES = ['take.json', 'plates', 'words', 'desktop.ini', '.DS_Store', 'Thumbs.db'];
/** Fields that show no keyboard text until a whole value is there. */
const WHOLE_VALUES = ['date', 'time', 'month', 'week', 'datetime-local', 'color', 'range'];
const POINTS_AT = ['click', 'clickResponse', 'type', 'fill', 'clear', 'select', 'hover', 'point', 'check', 'uncheck', 'upload'];

const pick = (source, keys) => Object.fromEntries(keys.filter((key) => source?.[key] !== undefined).map((key) => [key, source[key]]));

/** Whether a definition uses film mode. */
export function isFilm(definition) {
  return definition.motion === 'film';
}

/** What a take was filmed from. Narration, timing, pointer, and camera settings are left out: they need no new take. */
export function takeFingerprint(definition) {
  const steps = (list = []) => list.map((step) => ({ ...pick(step, CAPTURE_KEYS),
    ...(step.camera?.selector ? { camera: step.camera.selector } : {}),
    ...(step.spotlight?.selector ? { spotlight: step.spotlight.selector } : {}),
    ...(step.then ? { then: steps(step.then) } : {}), ...(step.else ? { else: steps(step.else) } : {}) }));
  const content = { version: TAKE_VERSION, ...pick(definition, DEFINITION_KEYS), captureScale: definition.film?.captureScale, css: definition.film?.css,
    startAt: definition.film?.startAt,
    ...(definition.film?.before ? { before: steps(definition.film.before) } : {}),
    ...(definition.evidence?.length ? { evidence: definition.evidence } : {}),
    steps: steps(definition.steps) };
  return shortHash(content);
}

const shortHash = (content) => crypto.createHash('sha256').update(JSON.stringify(content)).digest('hex').slice(0, 20);

/** What else decides about the pictures of a take. Takes made before this was kept are still good without it. */
function takeDetails(definition) {
  const { forbid, loading, scroll } = definition.film ?? {};
  const lasting = (steps = []) => steps.flatMap((step) => [...(step.live ? [step.ms ?? 1000] : []), ...lasting(step.then), ...lasting(step.else)]);
  return shortHash({ forbid, loading, scroll, live: lasting(definition.steps) });
}

const viewportOf = (definition) => definition.viewport ?? { width: 1280, height: 720 };

/** Whether a take on disk still shows what a definition asks for, sharp enough for its video. */
export function takeMatches(take, source) {
  if (take.fingerprint !== takeFingerprint(source)) return false;
  if (take.details === undefined) return true;
  const definition = applyRecordingPreset(structuredClone(source));
  return take.details === takeDetails(definition) && take.scale > captureScale(definition, viewportOf(definition)) - 0.001;
}

/**
 * The device scale factor of the plates: half as large again as the finished picture, so a zoom stays sharp. A draft is
 * smaller than its video (`film.fullSize`), and both use the same take.
 */
export function captureScale(definition, viewport) {
  const { width } = definition.film?.fullSize ?? definition.film?.size ?? definition.outputSize ?? viewport;
  return definition.film?.captureScale ?? Math.max(2, (1.5 * width) / viewport.width);
}

/**
 * Runs in the frame of an element: the scroll moves that bring it into the comfortable part of the picture. For an
 * element inside a frame, `part` is the place of that element in the frame `element`. Returns how far the longest move
 * goes, and where the element then stands.
 */
function planReveal(element, { margin, align, part }) {
  const moves = [];
  const root = document.scrollingElement;
  const above = (node) => node.assignedSlot ?? node.parentElement ?? node.getRootNode().host ?? null;
  const place = () => {
    const box = element.getBoundingClientRect();
    if (!part) return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
    const css = getComputedStyle(element);
    const [x, y] = [box.left + element.clientLeft + parseFloat(css.paddingLeft), box.top + element.clientTop + parseFloat(css.paddingTop)];
    return { left: x + part.left, top: y + part.top, right: x + part.right, bottom: y + part.bottom };
  };
  const shift = (low, high, start, end) => {
    const room = high - low;
    const pad = Math.min(room * margin, Math.max(0, (room - (end - start)) / 2));
    if (align !== 'center' && start >= low + Math.min(pad, 24) && end <= high - Math.min(pad, 24)) return 0;
    if (align === 'top' || end - start > room) return start - low - Math.min(pad, 24);
    return align === 'center' ? (start + end) / 2 - (low + high) / 2 : start < low + pad ? start - low - pad : end - high + pad;
  };
  // A header that stays in place covers the top of the window.
  const covered = (target) => {
    const x = Math.min(Math.max((target.left + target.right) / 2, 1), innerWidth - 1);
    for (let node = document.elementFromPoint(x, 2); node && node !== root; node = node.parentElement) {
      const { bottom, height } = node.getBoundingClientRect();
      if (['fixed', 'sticky'].includes(getComputedStyle(node).position)) return height < innerHeight / 3 ? bottom : 0;
    }
    return 0;
  };
  const saved = [];
  for (let node = above(element) ?? root; node; node = node === root ? null : above(node) ?? root) {
    const css = getComputedStyle(node);
    const isRoot = node === root;
    const canY = node.scrollHeight > node.clientHeight + 1 && (isRoot || /auto|scroll|overlay/.test(css.overflowY));
    const canX = node.scrollWidth > node.clientWidth + 1 && (isRoot || /auto|scroll|overlay/.test(css.overflowX));
    if (!canY && !canX) continue;
    const target = place();
    const frame = isRoot ? { top: covered(target), left: 0, bottom: innerHeight, right: innerWidth } : node.getBoundingClientRect();
    const from = { x: node.scrollLeft, y: node.scrollTop };
    node.scrollTo({ left: from.x + (canX ? shift(frame.left, frame.right, target.left, target.right) : 0),
      top: from.y + (canY ? shift(frame.top, frame.bottom, target.top, target.bottom) : 0), behavior: 'instant' });
    const to = { x: node.scrollLeft, y: node.scrollTop };
    saved.push([node, from]);
    if (Math.abs(to.x - from.x) >= 1 || Math.abs(to.y - from.y) >= 1) moves.push({ node, from, to });
  }
  const reached = place();
  for (const [node, from] of saved) node.scrollTo({ left: from.x, top: from.y, behavior: 'instant' });
  window.__demoVideoScroll = moves;
  return { distance: moves.reduce((longest, { from, to }) => Math.max(longest, Math.hypot(to.x - from.x, to.y - from.y)), 0), place: reached };
}

/**
 * Runs in every frame before the page: a clock that can be held. A scroll is filmed picture by picture, which takes much
 * longer than the scroll does, and a page must not call itself out of date in the middle of it.
 */
function installClock() {
  const real = Date;
  let lost = 0;
  let since = null;
  const now = () => (since ?? real.now()) - lost;
  window.__demoVideoClock = {
    hold() { since ??= real.now(); },
    release() {
      if (since !== null) lost += real.now() - since;
      since = null;
    },
  };
  window.Date = new Proxy(real, {
    construct: (target, values, type) => Reflect.construct(target, values.length ? values : [now()], type),
    apply: () => new real(now()).toString(),
    get: (target, key) => (key === 'now' ? now : Reflect.get(target, key)),
  });
}

/** Runs in the page: plan a scroll by a distance, in the window or in one container. */
function planScroll(element, { x, y }) {
  const node = element ?? document.scrollingElement;
  const from = { x: node.scrollLeft, y: node.scrollTop };
  // A container that reads from right to left starts at 0 and counts down.
  const most = node.scrollWidth - node.clientWidth;
  const [low, high] = getComputedStyle(node).direction === 'rtl' ? [-most, 0] : [0, most];
  const to = { x: Math.min(Math.max(low, from.x + x), high),
    y: Math.min(Math.max(0, from.y + y), node.scrollHeight - node.clientHeight) };
  window.__demoVideoScroll = [{ node, from, to }];
  return Math.hypot(to.x - from.x, to.y - from.y);
}

/** Runs in the page: put every planned scroll at `share` of its way. */
function applyScroll(share) {
  for (const { node, from, to } of window.__demoVideoScroll) {
    node.scrollTo({ left: from.x + (to.x - from.x) * share, top: from.y + (to.y - from.y) * share, behavior: 'instant' });
  }
}

/** Runs in the page: resolve once the page has been painted. A frame without scripts never calls back, so the page itself is asked. */
function painted() {
  return new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); });
}

/** Runs in every frame before the page: styles of the recording, such as one that hides a development badge. */
function addStyles(css) {
  const add = () => document.documentElement.append(Object.assign(document.createElement('style'), { textContent: css }));
  if (document.documentElement) add();
  else new MutationObserver((_, observer) => { if (document.documentElement) { observer.disconnect(); add(); } }).observe(document, { childList: true });
}

/** Runs in the page: resolve once nothing loads, animates, or changes for `quietMs`, or after `limitMs`. */
function waitUntilQuiet({ loading, quietMs, limitMs }) {
  return new Promise((resolve) => {
    const started = performance.now();
    let changed = started;
    const observer = new MutationObserver(() => { changed = performance.now(); });
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    const visible = (element) => element.checkVisibility?.({ checkOpacity: true }) ?? element.getClientRects().length > 0;
    const check = () => {
      const now = performance.now();
      const busy = loading.some((selector) => [...document.querySelectorAll(selector)].some(visible));
      const moving = document.getAnimations().some((animation) => animation.playState === 'running'
        && Number.isFinite(animation.effect?.getComputedTiming().endTime));
      if (busy || moving) changed = now;
      if (now - changed >= quietMs || now - started >= limitMs) {
        observer.disconnect();
        resolve({ busy, ms: Math.round(now - started) });
      } else setTimeout(check, 40);
    };
    check();
  });
}

/**
 * Runs in every frame: the text a viewer can read, field values included. `area` is the part of this frame that is in the
 * picture. For a `frame` element it returns the part of that frame which can be seen, or null, instead of its text.
 */
function visibleText(frame, area) {
  const found = [];
  const shown = (node, rect) => {
    let box = { left: Math.max(area.left, rect.left), top: Math.max(area.top, rect.top), right: Math.min(area.right, rect.right),
      bottom: Math.min(area.bottom, rect.bottom) };
    let clipped = true;
    for (let parent = node; parent; parent = parent.assignedSlot ?? parent.parentElement ?? parent.getRootNode().host) {
      const css = getComputedStyle(parent);
      if (css.visibility === 'hidden' && parent === node) return null;
      if (Number(css.opacity) === 0) return null;
      if (clipped && (css.overflowX !== 'visible' || css.overflowY !== 'visible')) {
        const clip = parent.getBoundingClientRect();
        box = { left: Math.max(box.left, clip.left), top: Math.max(box.top, clip.top), right: Math.min(box.right, clip.right),
          bottom: Math.min(box.bottom, clip.bottom) };
      }
      // An element that keeps its place in the window is not cut off by the ones around it.
      if (css.position === 'fixed') clipped = false;
    }
    return box.right - box.left > 1 && box.bottom - box.top > 1 ? box : null;
  };
  if (frame) {
    const css = getComputedStyle(frame);
    const rect = frame.getBoundingClientRect();
    const [x, y] = [rect.left + frame.clientLeft + parseFloat(css.paddingLeft), rect.top + frame.clientTop + parseFloat(css.paddingTop)];
    const box = shown(frame, rect);
    return box && { left: box.left - x, top: box.top - y, right: box.right - x, bottom: box.bottom - y };
  }
  /** The block an element belongs to: text in the same block reads as one line. */
  const blockOf = (element) => {
    let block = element;
    while (block.parentElement && /^(inline|contents)/.test(getComputedStyle(block).display)) block = block.parentElement;
    return block;
  };
  const walk = (root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    const range = document.createRange();
    // A word can be put together from several elements, such as one for each letter.
    let line = { block: null, parts: [] };
    const finish = () => { if (line.parts.filter((part) => part.trim()).length > 1) found.push(line.parts.join('').replace(/\s+/g, ' ').trim()); };
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        if (node.tagName === 'BR') { finish(); line = { block: null, parts: [] }; }
        continue;
      }
      if (!node.parentElement) continue;
      if (!node.data.trim()) { line.parts.push(' '); continue; }
      range.selectNodeContents(node);
      if (![...range.getClientRects()].some((rect) => shown(node.parentElement, rect))) continue;
      found.push(node.data.trim());
      const block = blockOf(node.parentElement);
      if (block !== line.block) { finish(); line = { block, parts: [] }; }
      line.parts.push(node.data);
    }
    finish();
    for (const field of root.querySelectorAll('input,textarea,select')) {
      if (field.type === 'password' || !shown(field, field.getBoundingClientRect())) continue;
      found.push(field.tagName === 'SELECT' ? field.selectedOptions[0]?.text ?? '' : field.value || field.placeholder);
    }
    for (const element of root.querySelectorAll('*')) if (element.shadowRoot) walk(element.shadowRoot);
  };
  if (document.body) walk(document.body);
  return found.filter(Boolean).join('\n');
}

/** Forbidden words in a text. A word made of letters only matches as a whole word; anything else matches anywhere. */
export function forbiddenWords(text, words = []) {
  return words.filter((word) => {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(/^[\p{L}\p{N} ]+$/u.test(word) ? `(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])` : escaped, 'iu').test(text);
  });
}

/** Put a finished folder in its place. A sync or virus scanner can hold a file for a moment on Windows, so it tries again. */
async function moveInto(working, directory) {
  for (let left = 20; ; left -= 1) {
    try {
      fs.rmSync(directory, { recursive: true, force: true });
      fs.renameSync(working, directory);
      return;
    } catch (error) {
      if (!left || !['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'].includes(error.code)) throw error;
      await new Promise((resolve) => { setTimeout(resolve, 500); });
    }
  }
}

/** Refuse to put a take where a folder with other files is. */
function checkTakeFolder(directory) {
  const other = fs.existsSync(directory) ? fs.readdirSync(directory).filter((name) => !TAKE_FILES.includes(name)) : [];
  if (other.length) throw new Error(`${directory} holds files that belong to no take, such as ${other[0]}. Choose another folder with --takes or "takes".`);
}

/** The frames an element is in, from its own out to the page. */
async function framesOf(target) {
  const frames = [];
  for (let frame = await (await target.elementHandle()).ownerFrame(); frame; frame = frame.parentFrame()) frames.push(frame);
  return frames;
}

/** Stop waiting for a page that no longer answers, because a script of it never ends. */
async function answered(promise, limitMs, label) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label}: the page has not answered for ${Math.round(limitMs / 1000)} seconds.`)), limitMs); });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

class FilmTake {
  constructor(page, session, definition, directory, scale) {
    Object.assign(this, { page, session, definition, directory, scale });
    this.viewport = page.viewportSize();
    this.settings = definition.film ?? {};
    this.plates = [];
    this.steps = [];
    this.found = [];
    this.lastDigest = null;
  }

  /** Keep a picture of the page as it is now and check the words on it; an unchanged page gives the plate it already has. */
  async plate(label = this.label) {
    // The cut-out counts from the top of the document, so a window that is scrolled moves it.
    const { cssVisualViewport: { pageX, pageY } } = await this.session.send('Page.getLayoutMetrics');
    const { data } = await this.session.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true,
      clip: { x: pageX, y: pageY, width: this.viewport.width, height: this.viewport.height, scale: this.scale } });
    const digest = crypto.createHash('sha1').update(data).digest('hex');
    if (digest !== this.lastDigest) {
      this.lastDigest = digest;
      const file = path.join('plates', `${String(this.plates.length).padStart(4, '0')}.png`);
      fs.writeFileSync(path.join(this.directory, file), Buffer.from(data, 'base64'));
      this.plates.push(file.replaceAll('\\', '/'));
      await this.checkWords(label);
    }
    return this.plates.length - 1;
  }

  /** Wait off camera until the page has settled, and keep its picture. */
  async settled(label, step = {}) {
    this.label = label;
    const limitMs = step.settleMs ?? this.settings.settleMs ?? 8000;
    if (step.readySelector) {
      await this.page.locator(locatorText(step.readySelector)).first().waitFor({ state: 'visible', timeout: step.timeout ?? 20_000 });
    }
    await this.page.waitForLoadState('load').catch(() => {});
    await this.page.waitForLoadState('networkidle', { timeout: Math.min(limitMs, 1500) }).catch(() => {});
    const quiet = { loading: [...LOADING, ...(this.settings.loading ?? [])], quietMs: this.settings.quietMs ?? 300, limitMs };
    const wait = () => this.page.evaluate(waitUntilQuiet, quiet);
    // A page change destroys the first wait; the new page gets its own.
    const state = await answered(wait().catch(wait), 2 * limitMs + 15_000, label);
    if (state.busy) throw new Error(`${label}: the page was still loading after ${limitMs} ms.`);
    return this.plate();
  }

  /** The text in a frame and in the frames inside it, as far as `area` of it is in the picture. */
  async textOf(frame, area) {
    const texts = [await frame.evaluate(`(${visibleText})(null, ${JSON.stringify(area)})`)];
    for (const child of frame.childFrames()) {
      const element = await child.frameElement().catch(() => null);
      const seen = await element?.evaluate(visibleText, area).catch(() => null);
      if (seen) texts.push(await this.textOf(child, seen));
    }
    return texts.filter(Boolean).join('\n');
  }

  async checkWords(label) {
    if (!this.settings.forbid?.length) return;
    const text = await this.textOf(this.page.mainFrame(), { left: 0, top: 0, right: this.viewport.width, bottom: this.viewport.height });
    for (const word of forbiddenWords(text, this.settings.forbid)) {
      const line = text.split('\n').find((entry) => forbiddenWords(entry, [word]).length) ?? '';
      this.found.push(`${label}: ${JSON.stringify(word)} in ${JSON.stringify(line.slice(0, 90))}`);
    }
  }

  async target(step, selector = step.selector) {
    const resolved = locatorText(selector);
    const matches = this.page.locator(resolved);
    await matches.first().waitFor({ state: 'visible', timeout: step.timeout ?? 8000 });
    const count = await matches.count();
    if (!step.allowMultiple && count !== 1) {
      throw new Error(`selector ${JSON.stringify(resolved)} matched ${count} elements; expected exactly 1`);
    }
    return matches.first();
  }

  /** Film an eased scroll that was planned in `frames`, the page itself by default: one plate for each picture. */
  async scroll(distance, durationMs, label, frames = [this.page.mainFrame()]) {
    if (distance < 1) return null;
    this.label = label;
    const { ms, shares } = scrollPlan(distance, durationMs, this.settings.scroll);
    const plates = [];
    // A frame that leaves the page in the meantime has no clock to set.
    const clock = (action) => Promise.all(this.page.frames().map((frame) => frame.evaluate((name) => window.__demoVideoClock?.[name](), action).catch(() => {})));
    await clock('hold');
    for (const share of shares) {
      for (const frame of frames) await frame.evaluate(applyScroll, share);
      await this.page.evaluate(painted);
      plates.push(await this.plate());
    }
    await clock('release');
    plates[plates.length - 1] = await this.settled(label);
    return { ms, plates, distance: Math.round(distance) };
  }

  /** Bring an element to the middle of the picture at once; the way there is not in the clip. */
  async placeAt(selector, step = {}) {
    const target = await this.target({ allowMultiple: true, timeout: step.timeout ?? 20_000 }, selector);
    await target.evaluate((element, block) => element.scrollIntoView({ block, behavior: 'instant' }), step.align === 'top' ? 'start' : 'center');
  }

  /** Go through the steps of `film.before` and drop their pictures: the clip starts with what they leave on the page. */
  async prepare(steps) {
    for (const [index, step] of steps.entries()) await this.step(step, [index], 'before ');
    await this.page.mouse.move(0, 0);
  }

  /** Forget the pictures so far and take the one the clip starts with. */
  async restart() {
    for (const file of this.plates) fs.rmSync(path.join(this.directory, file), { force: true });
    this.plates = [];
    this.steps = [];
    this.found = [];
    this.lastDigest = null;
    await this.settled('the first page');
  }

  /** Check the evidence of the definition that belongs after step `index`, or at the end of the take. */
  async prove(evidence, index) {
    for (const entry of evidence.filter(({ afterStep }) => (afterStep === 'final' ? undefined : afterStep) === index)) {
      const found = this.page.locator(locatorText(entry.selector));
      if (entry.state === 'visible') await found.first().waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
      const count = await found.count();
      let problem = count < (entry.minCount ?? 1) || count > (entry.maxCount ?? Infinity) ? `found ${count}` : null;
      if (!problem && entry.state === 'visible' && !(await found.first().isVisible())) problem = 'not visible';
      const text = !problem && entry.text ? await found.first().innerText() : '';
      if (!problem && entry.text && !text.includes(resolveVars(entry.text))) problem = `reads ${JSON.stringify(text.slice(0, 90))}`;
      if (problem) throw new Error(`evidence ${JSON.stringify(entry.name)}: ${problem} (${entry.selector})`);
    }
  }

  async reveal(target, step, label) {
    if (step.reveal === false) return null;
    const wanted = { margin: step.margin ?? this.settings.scroll?.margin ?? 0.18, align: step.align };
    const frames = await framesOf(target);
    let { distance, place } = await target.evaluate(planReveal, wanted);
    // A frame that is itself further down the page has to come into the picture as well.
    for (const frame of frames.slice(0, -1)) {
      const outer = await (await frame.frameElement()).evaluate(planReveal, { ...wanted, part: place });
      distance = Math.max(distance, outer.distance);
      place = outer.place;
    }
    return this.scroll(distance, step.scrollMs, label, frames);
  }

  async box(target) {
    const box = await target.boundingBox();
    if (!box) throw new Error('the target has no visible box');
    return Object.fromEntries(Object.entries(box).map(([key, value]) => [key, Math.round(value * 10) / 10]));
  }

  /** Move the page's own mouse to the target, so that it lights up as it will when the drawn pointer arrives. */
  async pointAt(target, step, entry, label) {
    entry.box = await this.box(target);
    const { box } = entry;
    const at = step.at ?? (step.action === 'point' ? 'beside' : { x: 0.5, y: 0.5 });
    const { width, height } = this.viewport;
    if (box.x >= width - 1 || box.y >= height - 1 || box.x + box.width <= 1 || box.y + box.height <= 1) {
      throw new Error('the target is outside the picture; leave out "reveal": false, or scroll to it first');
    }
    // Of a target larger than the window, the pointer goes to a part that is in the picture.
    const within = (value, start, length, room) => Math.min(Math.max(value, Math.max(start, 0) + 1), Math.min(start + length, room) - 1);
    entry.point = at === 'beside'
      ? { x: Math.min(box.x + box.width + 14, width - 24), y: within(box.y + box.height / 2, box.y, box.height, height) }
      : { x: within(box.x + box.width * (at.x ?? 0.5), box.x, box.width, width), y: within(box.y + box.height * (at.y ?? 0.5), box.y, box.height, height) };
    await this.page.mouse.move(entry.point.x, entry.point.y);
    entry.cursor = at === 'beside' ? 'default'
      : await target.evaluate((element) => window.__demoVideoCursorStyle?.(element) ?? 'default').catch(() => 'default');
    entry.hover = await this.settled(`${label} (pointer on the target)`);
    return { x: entry.point.x, y: entry.point.y };
  }

  async type(step, entry, target) {
    const text = resolveVars(step.text);
    if (step.paste || step.action === 'fill') {
      if (step.action === 'fill') await target.fill(text);
      else await this.page.keyboard.insertText(text);
      entry.typed = [await this.plate()];
      return;
    }
    const kind = await target.evaluate((element) => (element.tagName === 'INPUT' ? element.type : null));
    if (WHOLE_VALUES.includes(kind)) throw new Error(`a ${kind} field takes no typed text; use "action": "fill" with its whole value, such as "2027-01-31" for a date`);
    entry.typed = [];
    for (const character of text) {
      await this.page.keyboard.type(character);
      entry.typed.push(await this.plate());
    }
    // The schedule needs the rhythm of the words, not the words.
    entry.rhythm = text.replace(/[^\s.,;:!?]/g, 'x');
  }

  async act(step, entry, label) {
    const { page } = this;
    if (step.action === 'navigate') {
      await page.goto(resolveVars(step.url), { waitUntil: 'load', timeout: step.timeout ?? 20_000 });
      if (step.to) await this.placeAt(step.to, step);
      return;
    }
    if (step.action === 'keyboard') {
      await page.keyboard.press(step.key);
      return;
    }
    const visual = step.action === 'upload' ? step.visualSelector ?? step.selector : step.selector;
    const target = await this.target(step, visual);
    entry.scroll = await this.reveal(target, step, `${label} (scroll)`);
    const point = await this.pointAt(target, step, entry, label);
    const press = () => page.mouse.click(point.x, point.y);
    switch (step.action) {
      case 'hover': case 'point': break;
      case 'click': case 'check': case 'uncheck':
        await target.click({ trial: true, timeout: step.timeout ?? 8000,
          position: { x: point.x - entry.box.x, y: point.y - entry.box.y } });
        await press();
        break;
      case 'clickResponse': {
        const [response] = await Promise.all([page.waitForResponse((answer) => answer.url().includes(resolveVars(step.urlPattern))
          && (!step.method || answer.request().method() === step.method), { timeout: step.timeout ?? 10_000 }), press()]);
        if (step.status !== undefined && response.status() !== step.status) {
          throw new Error(`response status ${response.status()} did not equal ${step.status}`);
        }
        break;
      }
      case 'type': case 'fill': case 'clear':
        await press();
        if (step.clear || step.action !== 'type') await target.fill('');
        entry.focused = await this.plate();
        if (step.action !== 'clear') await this.type(step, entry, target);
        break;
      case 'select': await target.selectOption(step.value); break;
      case 'upload':
        await page.locator(locatorText(step.selector)).setInputFiles([step.files].flat().map(resolveVars));
        break;
      default: throw new Error(`Unknown action ${step.action}.`);
    }
    if (step.action === 'check' && !(await target.isChecked())) throw new Error('the box is not checked after the click');
    if (step.action === 'uncheck' && await target.isChecked()) throw new Error('the box is still checked after the click');
  }

  /** Film a page that changes by itself for `ms`: every new state with the time it appeared. */
  async live(ms) {
    const started = Date.now();
    const plates = [];
    while (Date.now() - started < ms) {
      const at = Date.now() - started;
      const plate = await this.plate();
      if (plates.at(-1)?.plate !== plate) plates.push({ at, plate });
    }
    return plates;
  }

  async step(step, place, part = '') {
    const label = `${part}step ${place[0] + 1} (${step.action}${step.selector ? ` ${step.selector}` : ''})`;
    const entry = { place, action: step.action };
    const before = this.plates.length - 1;
    try {
      await waitBeforeStep(this.page, step);
      if (step.action === 'if') {
        const branch = await conditionMatches(this.page, step.condition) ? 'then' : 'else';
        for (const [index, nested] of (step[branch] ?? []).entries()) await this.step(nested, [...place, branch, index], part);
        return;
      }
      if (POINTS_AT.includes(step.action) || ['keyboard', 'navigate'].includes(step.action)) {
        const address = this.page.url();
        await this.act(step, entry, label);
        entry.after = ['hover', 'point'].includes(step.action) ? entry.hover : await this.settled(label, step);
        if (step.to && ['click', 'clickResponse'].includes(step.action)) {
          await this.placeAt(step.to, step);
          entry.after = await this.settled(label);
        }
        entry.moved = this.page.url() !== address;
        if (entry.point) {
          // What is under the pointer inside a frame cannot be asked from the page; there the pointer keeps its shape.
          entry.cursorAfter = await this.page.evaluate(({ x, y }) => {
            const under = document.elementFromPoint(x, y);
            return under?.tagName === 'IFRAME' ? null : window.__demoVideoCursorStyle?.(under) ?? 'default';
          }, entry.point) ?? undefined;
        }
      } else if (step.action === 'scroll') {
        const container = step.selector ? await this.target(step) : null;
        if (step.to) entry.scroll = await this.reveal(await this.target(step, step.to), step, label);
        else {
          const by = { x: step.x ?? 0, y: step.y ?? 0 };
          const distance = container ? await container.evaluate(planScroll, by) : await this.page.evaluate(`(${planScroll})(null, ${JSON.stringify(by)})`);
          entry.scroll = await this.scroll(distance, step.duration, label, container ? (await framesOf(container)).slice(0, 1) : undefined);
        }
        entry.after = this.plates.length - 1;
      } else if (['zoom', 'camera', 'spotlight'].includes(step.action)) {
        if (step.selector) {
          const target = await this.target(step);
          entry.scroll = await this.reveal(target, step, label);
          entry.box = await this.box(target);
        } else if (step.box) entry.box = step.box;
        entry.after = this.plates.length - 1;
      } else if (step.action === 'assert') {
        await assertStep(this.page, step);
        return;
      } else if (step.action === 'waitForNetwork') {
        await this.page.waitForResponse((response) => response.url().includes(resolveVars(step.urlPattern)), { timeout: step.timeout ?? 10_000 });
        entry.after = await this.settled(label, step);
      } else if (['wait', 'hideCursor', 'showCursor', 'screenshot'].includes(step.action)) {
        this.label = label;
        if (step.live) entry.live = await this.live(step.ms ?? 1000);
        entry.after = step.waitFor || step.live ? await this.settled(label, step) : before;
      } else throw new Error(`Unknown action ${step.action}.`);
      // A camera or spotlight on another element than the one the step acts on needs that element's box as well.
      if (step.camera?.selector) entry.cameraBox = await this.box(await this.target(step, step.camera.selector));
      if (step.spotlight?.selector) entry.spotlightBox = await this.box(await this.target(step, step.spotlight.selector));
    } catch (error) {
      throw new Error(`${label}: ${error.message}`, { cause: error });
    }
    this.steps.push(entry);
  }
}

/** Read a take, or null when the folder has none. */
export function readTake(directory) {
  const file = path.join(directory, 'take.json');
  return fs.existsSync(file) ? { ...JSON.parse(fs.readFileSync(file, 'utf8')), directory: path.resolve(directory) } : null;
}

/**
 * Film a definition into `directory`: take.json and its plates. A failed take leaves an earlier one in that folder as it
 * was. Returns the take.
 */
export async function captureTake(source, directory, options = {}) {
  const folder = path.resolve(directory);
  return withLock(`${folder}.lock`, `the take ${folder}`, () => film(source, folder, options));
}

async function film(source, directory, options) {
  const definition = applyRecordingPreset(structuredClone(source));
  const viewport = viewportOf(definition);
  const scale = captureScale(definition, viewport);
  const working = `${directory}.new`;
  checkTakeFolder(directory);
  checkTakeFolder(working);
  const { chromium } = await import('playwright');
  fs.rmSync(working, { recursive: true, force: true });
  fs.mkdirSync(path.join(working, 'plates'), { recursive: true });
  const browser = await chromium.launch({ headless: options.headless ?? true });
  try {
    const { state, setupScroll } = await prepareState(browser, definition);
    const context = await browser.newContext({ ...contextOptions(definition, state), viewport, deviceScaleFactor: scale });
    await context.addInitScript(installCursorStyle, { style: 'default' });
    await context.addInitScript(installClock);
    if (definition.film?.css) await context.addInitScript(addStyles, definition.film.css);
    if (!definition.setup && definition.cookies?.length) await context.addCookies(definition.cookies);
    const page = await context.newPage();
    // Without a mouse on the page nothing is lit up at the start.
    await openTarget(page, definition, setupScroll);
    const take = new FilmTake(page, await context.newCDPSession(page), definition, working, scale);
    await take.settled('the first page');
    const { before, startAt } = definition.film ?? {};
    if (before) await take.prepare(before);
    if (startAt) await take.placeAt(startAt);
    if (before || startAt) await take.restart();
    for (const [index, step] of (definition.steps ?? []).entries()) {
      await take.step(step, [index]);
      await take.prove(definition.evidence ?? [], index);
    }
    await take.prove(definition.evidence ?? []);
    if (take.found.length) {
      throw new Error(`words that must not be seen are on the page:\n  ${[...new Set(take.found)].join('\n  ')}`);
    }
    // The pictures count as well: a page can change between two takes of the same steps.
    const pictures = crypto.createHash('sha1');
    for (const file of take.plates) pictures.update(fs.readFileSync(path.join(working, file)));
    const log = { version: TAKE_VERSION, fingerprint: takeFingerprint(definition), details: takeDetails(definition), viewport, scale,
      size: { width: Math.round(viewport.width * scale), height: Math.round(viewport.height * scale) },
      pictures: pictures.digest('hex'), plates: take.plates, steps: take.steps };
    fs.writeFileSync(path.join(working, 'take.json'), `${JSON.stringify(log, null, 1)}\n`);
  } catch (error) {
    fs.rmSync(working, { recursive: true, force: true });
    throw error;
  } finally {
    await browser.close();
  }
  await moveInto(working, directory);
  return readTake(directory);
}
