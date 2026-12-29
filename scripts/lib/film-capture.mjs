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
import { applyRecordingPreset } from './presets.mjs';
import { assertStep, conditionMatches, contextOptions, openTarget, prepareState, resolveVars, waitBeforeStep } from './recorder-adapter.mjs';

const TAKE_VERSION = 2;
/** Elements that mean the page is still loading; `film.loading` adds the app's own. */
const LOADING = ['[aria-busy="true"]', '[role="progressbar"]:not([aria-valuenow])'];
const CAPTURE_KEYS = ['action', 'selector', 'text', 'key', 'url', 'at', 'to', 'x', 'y', 'files', 'visualSelector', 'value', 'kind',
  'equals', 'min', 'max', 'condition', 'then', 'else', 'waitFor', 'readySelector', 'urlPattern', 'method', 'status', 'paste', 'live',
  'clear', 'duration', 'box', 'reveal', 'margin', 'align', 'scrollMs'];
const DEFINITION_KEYS = ['url', 'viewport', 'colorScheme', 'locale', 'timezoneId', 'setup', 'localStorage', 'cookies', 'headers',
  'waitForSelector', 'storageState'];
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
    steps: steps(definition.steps) };
  return crypto.createHash('sha256').update(JSON.stringify(content)).digest('hex').slice(0, 20);
}

/** The device scale factor of the plates: half as large again as the finished picture, so a zoom stays sharp. */
export function captureScale(definition, viewport) {
  const width = (definition.outputSize ?? definition.film?.size ?? viewport).width;
  return definition.film?.captureScale ?? Math.max(2, (1.5 * width) / viewport.width);
}

/** Runs in the page: the scroll moves that bring an element into the comfortable part of the picture. */
function planReveal(element, { margin, align }) {
  const moves = [];
  const root = document.scrollingElement;
  const shift = (low, high, start, end) => {
    const room = high - low;
    const pad = Math.min(room * margin, Math.max(0, (room - (end - start)) / 2));
    if (align !== 'center' && start >= low + Math.min(pad, 24) && end <= high - Math.min(pad, 24)) return 0;
    if (align === 'top' || end - start > room) return start - low - Math.min(pad, 24);
    return align === 'center' ? (start + end) / 2 - (low + high) / 2 : start < low + pad ? start - low - pad : end - high + pad;
  };
  const saved = [];
  for (let node = element.parentElement; node; node = node === root ? null : node.parentElement ?? root) {
    const css = getComputedStyle(node);
    const isRoot = node === root;
    const canY = node.scrollHeight > node.clientHeight + 1 && (isRoot || /auto|scroll|overlay/.test(css.overflowY));
    const canX = node.scrollWidth > node.clientWidth + 1 && (isRoot || /auto|scroll|overlay/.test(css.overflowX));
    if (!canY && !canX) continue;
    const target = element.getBoundingClientRect();
    const frame = isRoot ? { top: 0, left: 0, bottom: innerHeight, right: innerWidth } : node.getBoundingClientRect();
    const from = { x: node.scrollLeft, y: node.scrollTop };
    node.scrollTo({ left: from.x + (canX ? shift(frame.left, frame.right, target.left, target.right) : 0),
      top: from.y + (canY ? shift(frame.top, frame.bottom, target.top, target.bottom) : 0), behavior: 'instant' });
    const to = { x: node.scrollLeft, y: node.scrollTop };
    saved.push([node, from]);
    if (Math.abs(to.x - from.x) >= 1 || Math.abs(to.y - from.y) >= 1) moves.push({ node, from, to });
  }
  for (const [node, from] of saved) node.scrollTo({ left: from.x, top: from.y, behavior: 'instant' });
  window.__demoVideoScroll = moves;
  return moves.reduce((longest, { from, to }) => Math.max(longest, Math.hypot(to.x - from.x, to.y - from.y)), 0);
}

/** Runs in the page: plan a scroll by a distance, in the window or in one container. */
function planScroll(element, { x, y }) {
  const node = element ?? document.scrollingElement;
  const from = { x: node.scrollLeft, y: node.scrollTop };
  const to = { x: Math.min(Math.max(0, from.x + x), node.scrollWidth - node.clientWidth),
    y: Math.min(Math.max(0, from.y + y), node.scrollHeight - node.clientHeight) };
  window.__demoVideoScroll = [{ node, from, to }];
  return Math.hypot(to.x - from.x, to.y - from.y);
}

/** Runs in the page: put every planned scroll at `share` of its way and wait until that is painted. */
function applyScroll(share) {
  for (const { node, from, to } of window.__demoVideoScroll) {
    node.scrollTo({ left: from.x + (to.x - from.x) * share, top: from.y + (to.y - from.y) * share, behavior: 'instant' });
  }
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

/** Runs in the page: the text a viewer can read, field values included. */
function visibleText() {
  const found = [];
  const shown = (node, rect) => {
    let box = { left: Math.max(0, rect.left), top: Math.max(0, rect.top), right: Math.min(innerWidth, rect.right),
      bottom: Math.min(innerHeight, rect.bottom) };
    for (let parent = node; parent && box.right - box.left > 1 && box.bottom - box.top > 1; parent = parent.parentElement) {
      const css = getComputedStyle(parent);
      if (css.visibility === 'hidden' && parent === node) return false;
      if (Number(css.opacity) === 0) return false;
      if (css.overflowX !== 'visible' || css.overflowY !== 'visible') {
        const clip = parent.getBoundingClientRect();
        box = { left: Math.max(box.left, clip.left), top: Math.max(box.top, clip.top), right: Math.min(box.right, clip.right),
          bottom: Math.min(box.bottom, clip.bottom) };
      }
    }
    return box.right - box.left > 1 && box.bottom - box.top > 1;
  };
  const walk = (root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.data.trim() || !node.parentElement) continue;
      range.selectNodeContents(node);
      if ([...range.getClientRects()].some((rect) => shown(node.parentElement, rect))) found.push(node.data.trim());
    }
    for (const element of root.querySelectorAll('*')) if (element.shadowRoot) walk(element.shadowRoot);
  };
  walk(document.body);
  for (const field of document.querySelectorAll('input,textarea,select')) {
    if (field.type === 'password' || !shown(field, field.getBoundingClientRect())) continue;
    found.push(field.tagName === 'SELECT' ? field.selectedOptions[0]?.text ?? '' : field.value || field.placeholder);
  }
  return found.filter(Boolean).join('\n');
}

/** Forbidden words in a text. A word made of letters only matches as a whole word; anything else matches anywhere. */
export function forbiddenWords(text, words = []) {
  return words.filter((word) => {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(/^[\p{L}\p{N} ]+$/u.test(word) ? `(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])` : escaped, 'iu').test(text);
  });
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

  /** Keep a picture of the page as it is now; an unchanged page gives the plate it already has. */
  async plate() {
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
    }
    return this.plates.length - 1;
  }

  /** Wait off camera until the page has settled, check the words on it, and keep its picture. */
  async settled(label, step = {}) {
    const limitMs = step.settleMs ?? this.settings.settleMs ?? 8000;
    if (step.readySelector) {
      await this.page.locator(resolveVars(step.readySelector)).first().waitFor({ state: 'visible', timeout: step.timeout ?? 20_000 });
    }
    await this.page.waitForLoadState('load').catch(() => {});
    await this.page.waitForLoadState('networkidle', { timeout: Math.min(limitMs, 1500) }).catch(() => {});
    const quiet = { loading: [...LOADING, ...(this.settings.loading ?? [])], quietMs: this.settings.quietMs ?? 300, limitMs };
    let state = await this.page.evaluate(waitUntilQuiet, quiet).catch(() => null);
    // A page change destroys the first wait; the new page gets its own.
    if (!state) state = await this.page.evaluate(waitUntilQuiet, quiet);
    if (state.busy) throw new Error(`${label}: the page was still loading after ${limitMs} ms.`);
    await this.checkWords(label);
    return this.plate();
  }

  async checkWords(label) {
    if (!this.settings.forbid?.length) return;
    const text = await this.page.evaluate(visibleText);
    for (const word of forbiddenWords(text, this.settings.forbid)) {
      const line = text.split('\n').find((entry) => forbiddenWords(entry, [word]).length) ?? '';
      this.found.push(`${label}: ${JSON.stringify(word)} in ${JSON.stringify(line.slice(0, 90))}`);
    }
  }

  async target(step, selector = step.selector) {
    const resolved = resolveVars(selector);
    const matches = this.page.locator(resolved);
    await matches.first().waitFor({ state: 'visible', timeout: step.timeout ?? 8000 });
    const count = await matches.count();
    if (!step.allowMultiple && count !== 1) {
      throw new Error(`selector ${JSON.stringify(resolved)} matched ${count} elements; expected exactly 1`);
    }
    return matches.first();
  }

  /** Film an eased scroll that was planned in the page: one plate for each frame. */
  async scroll(distance, durationMs, label) {
    if (distance < 1) return null;
    const { ms, shares } = scrollPlan(distance, durationMs, this.settings.scroll);
    const plates = [];
    for (const share of shares) {
      await this.page.evaluate(applyScroll, share);
      plates.push(await this.plate());
    }
    plates[plates.length - 1] = await this.settled(label);
    return { ms, plates, distance: Math.round(distance) };
  }

  async reveal(target, step, label) {
    if (step.reveal === false) return null;
    const distance = await target.evaluate(planReveal, { margin: step.margin ?? this.settings.scroll?.margin ?? 0.18, align: step.align });
    return this.scroll(distance, step.scrollMs, label);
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
    entry.point = at === 'beside'
      ? { x: Math.min(box.x + box.width + 14, this.viewport.width - 24), y: box.y + box.height / 2 }
      : { x: box.x + box.width * (at.x ?? 0.5), y: box.y + box.height * (at.y ?? 0.5) };
    await this.page.mouse.move(entry.point.x, entry.point.y);
    entry.cursor = at === 'beside' ? 'default'
      : await target.evaluate((element) => window.__demoVideoCursorStyle?.(element) ?? 'default').catch(() => 'default');
    entry.hover = await this.settled(`${label} (pointer on the target)`);
    return { x: entry.point.x, y: entry.point.y };
  }

  async type(step, entry) {
    const text = resolveVars(step.text);
    if (step.paste || step.action === 'fill') {
      await this.page.keyboard.insertText(text);
      entry.typed = [await this.plate()];
      return;
    }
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
        if (step.action !== 'clear') await this.type(step, entry);
        break;
      case 'select': await target.selectOption(step.value); break;
      case 'upload':
        await page.locator(resolveVars(step.selector)).setInputFiles([step.files].flat().map(resolveVars));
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

  async step(step, place) {
    const label = `step ${place[0] + 1} (${step.action}${step.selector ? ` ${step.selector}` : ''})`;
    const entry = { place, action: step.action };
    const before = this.plates.length - 1;
    try {
      await waitBeforeStep(this.page, step);
      if (step.action === 'if') {
        const branch = await conditionMatches(this.page, step.condition) ? 'then' : 'else';
        for (const [index, nested] of (step[branch] ?? []).entries()) await this.step(nested, [...place, branch, index]);
        return;
      }
      if (POINTS_AT.includes(step.action) || ['keyboard', 'navigate'].includes(step.action)) {
        const address = this.page.url();
        await this.act(step, entry, label);
        entry.after = ['hover', 'point'].includes(step.action) ? entry.hover : await this.settled(label, step);
        entry.moved = this.page.url() !== address;
        if (entry.point) {
          entry.cursorAfter = await this.page.evaluate(({ x, y }) => window.__demoVideoCursorStyle?.(document.elementFromPoint(x, y)) ?? 'default', entry.point);
        }
      } else if (step.action === 'scroll') {
        const container = step.selector ? await this.target(step) : null;
        if (step.to) entry.scroll = await this.reveal(await this.target(step, step.to), step, label);
        else {
          const by = { x: step.x ?? 0, y: step.y ?? 0 };
          const distance = container ? await container.evaluate(planScroll, by) : await this.page.evaluate(`(${planScroll})(null, ${JSON.stringify(by)})`);
          entry.scroll = await this.scroll(distance, step.duration, label);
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
  const definition = applyRecordingPreset(structuredClone(source));
  const { chromium } = await import('playwright');
  const viewport = definition.viewport ?? { width: 1280, height: 720 };
  const scale = captureScale(definition, viewport);
  const working = `${path.resolve(directory)}.new`;
  fs.rmSync(working, { recursive: true, force: true });
  fs.mkdirSync(path.join(working, 'plates'), { recursive: true });
  const browser = await chromium.launch({ headless: options.headless ?? true });
  try {
    const { state, setupScroll } = await prepareState(browser, definition);
    const context = await browser.newContext({ ...contextOptions(definition, state), viewport, deviceScaleFactor: scale });
    await context.addInitScript(installCursorStyle, { style: 'default' });
    if (definition.film?.css) await context.addInitScript(addStyles, definition.film.css);
    if (!definition.setup && definition.cookies?.length) await context.addCookies(definition.cookies);
    const page = await context.newPage();
    // Without a mouse on the page nothing is lit up at the start.
    await openTarget(page, definition, setupScroll);
    const take = new FilmTake(page, await context.newCDPSession(page), definition, working, scale);
    await take.settled('the first page');
    if (definition.film?.startAt) {
      // The clip starts scrolled to this element; the way there is not in it.
      await (await take.target({ allowMultiple: true }, definition.film.startAt)).evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
      take.plates = [];
      take.lastDigest = null;
      await take.settled('the first page');
    }
    for (const [index, step] of (definition.steps ?? []).entries()) await take.step(step, [index]);
    if (take.found.length) {
      throw new Error(`words that must not be seen are on the page:\n  ${[...new Set(take.found)].join('\n  ')}`);
    }
    const log = { version: TAKE_VERSION, fingerprint: takeFingerprint(definition), viewport, scale,
      size: { width: Math.round(viewport.width * scale), height: Math.round(viewport.height * scale) },
      plates: take.plates, steps: take.steps };
    fs.writeFileSync(path.join(working, 'take.json'), `${JSON.stringify(log, null, 1)}\n`);
  } catch (error) {
    fs.rmSync(working, { recursive: true, force: true });
    throw error;
  } finally {
    await browser.close();
  }
  fs.rmSync(directory, { recursive: true, force: true });
  fs.renameSync(working, directory);
  return readTake(directory);
}
