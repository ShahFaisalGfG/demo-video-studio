import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { hideCursor, recordPage, showCursor } from 'testreel';
import { HumanCursor, POINTER_ACTIONS, boxCenter, cursorSettings } from './human-cursor.mjs';
import { watchTestreelFailures } from './testreel-failures.mjs';
import { applyRecordingPreset, readDefinition } from './presets.mjs';
import { locatorText, resolveVars } from './variables.mjs';
import { capturePathFor, renderStage, sharpCaptureBlocker, stageLayout, startCapture } from './sharp-capture.mjs';

const RECORDING_FILES = new Set(['.webm', '.mp4', '.mkv', '.gif', '.png', '.json']);
// testreel nests one FFmpeg expression level per cursor move; past this count its post-processing fails.
const LINEAR_MOVE_LIMIT = 48;

function cleanOutput(outputDir) {
  for (const entry of fs.readdirSync(outputDir, { withFileTypes: true })) {
    if (entry.isFile() && RECORDING_FILES.has(path.extname(entry.name).toLowerCase())) {
      fs.rmSync(path.join(outputDir, entry.name));
    }
  }
}

function locator(page, selector) {
  return page.locator(locatorText(selector)).first();
}

/** Bring the one element a step works on into view. More than one match is a mistake unless the step has `allowMultiple`. */
export async function prepareSelector(page, selector, step) {
  const resolved = locatorText(selector);
  const matches = page.locator(resolved);
  const target = matches.first();
  await target.waitFor({ state: 'attached', timeout: step.timeout ?? 8000 });
  const count = await matches.count();
  if (!step.allowMultiple && count !== 1) {
    throw new Error(`selector ${JSON.stringify(resolved)} matched ${count} elements; expected exactly 1`);
  }
  await target.scrollIntoViewIfNeeded();
  await target.waitFor({ state: 'visible', timeout: step.timeout ?? 8000 });
  return target;
}

export async function assertStep(page, step) {
  const target = locator(page, step.selector);
  if (step.kind === 'count') {
    const count = await page.locator(locatorText(step.selector)).count();
    if ((step.equals !== undefined && count !== step.equals) ||
        (step.min !== undefined && count < step.min) ||
        (step.max !== undefined && count > step.max)) {
      throw new Error(`assert count failed for ${step.selector}: ${count}`);
    }
    return;
  }
  if (step.kind === 'hidden') {
    if (!(await target.isHidden())) throw new Error(`assert hidden failed for ${step.selector}`);
    return;
  }
  await target.waitFor({ state: 'attached', timeout: step.timeout ?? 8000 });
  if (step.kind === 'text') {
    const actual = (await target.innerText()).trim();
    const passed = step.equals !== undefined
      ? actual === resolveVars(step.equals)
      : actual.includes(resolveVars(step.text ?? ''));
    if (!passed) throw new Error(`assert text failed for ${step.selector}`);
  } else if (step.kind === 'visible' && !(await target.isVisible())) throw new Error(`assert visible failed for ${step.selector}`);
  else if (step.kind === 'enabled' && !(await target.isEnabled())) throw new Error(`assert enabled failed for ${step.selector}`);
  else if (step.kind === 'disabled' && await target.isEnabled()) throw new Error(`assert disabled failed for ${step.selector}`);
  else if (step.kind === 'checked' && !(await target.isChecked())) throw new Error(`assert checked failed for ${step.selector}`);
  else if (step.kind === 'unchecked' && await target.isChecked()) throw new Error(`assert unchecked failed for ${step.selector}`);
  else if (step.kind === 'value' && (await target.inputValue()) !== resolveVars(step.value)) {
    throw new Error(`assert value failed for ${step.selector}`);
  }
}

export async function conditionMatches(page, condition) {
  const target = locator(page, condition.selector);
  let matched;
  if (condition.state === 'attached') matched = (await target.count()) > 0;
  else if (condition.state === 'checked') matched = await target.isChecked().catch(() => false);
  else if (condition.state === 'enabled') matched = await target.isEnabled().catch(() => false);
  else if (condition.state === 'text') {
    matched = (await target.innerText().catch(() => '')).includes(resolveVars(condition.text ?? ''));
  } else matched = await target.isVisible().catch(() => false);
  return condition.not ? !matched : matched;
}

export async function waitBeforeStep(page, step) {
  if (!step.waitFor) return;
  if (step.waitFor === 'networkidle') {
    await page.waitForLoadState('networkidle', { timeout: step.timeout ?? 5000 });
  } else {
    await locator(page, step.waitFor).waitFor({ state: 'visible', timeout: step.timeout ?? 5000 });
  }
}

async function setupStep(page, step) {
  const target = step.selector ? locator(page, step.selector) : null;
  switch (step.action) {
    case 'wait': await page.waitForTimeout(step.ms ?? 1000); break;
    case 'click': await target.click({ timeout: step.timeout ?? 8000 }); break;
    case 'type': await target.pressSequentially(resolveVars(step.text), { delay: step.delay ?? 80 }); break;
    case 'fill': await target.fill(resolveVars(step.text)); break;
    case 'clear': await target.fill(''); break;
    case 'select': await target.selectOption(step.value); break;
    case 'check': await target.check(); break;
    case 'uncheck': await target.uncheck(); break;
    case 'upload': await target.setInputFiles(Array.isArray(step.files) ? step.files.map(resolveVars) : resolveVars(step.files)); break;
    case 'keyboard': await page.keyboard.press(step.key); break;
    default: throw new Error(`Unsupported setup action ${step.action}.`);
  }
}

/** Whether any step zooms, both branches of every condition included. */
function zooms(steps = []) {
  return steps.some((step) => step.action === 'zoom' || (step.zoom ?? 1) > 1 || zooms(step.then) || zooms(step.else));
}

/** Count the cursor moves testreel would composite, both branches of every condition included. */
function cursorMoves(steps = []) {
  return steps.reduce((total, step) => total + (POINTER_ACTIONS.includes(step.action) || step.action === 'upload' ? 1 : 0)
    + cursorMoves(step.then) + cursorMoves(step.else), 0);
}

async function executeStep(recorder, step, cursor) {
  const page = recorder.page;
  await waitBeforeStep(page, step);
  // testreel refuses a selector with several matches, so a step that allows them names the first one.
  const selector = step.selector ? locatorText(step.selector) + (step.allowMultiple ? ' >> nth=0' : '') : null;
  if (cursor?.zoomOutPending) {
    cursor.zoomOutPending = false;
    await cursor.zoom(null, 1);
  }
  if (selector && [...POINTER_ACTIONS, 'zoom'].includes(step.action)) {
    await prepareSelector(page, selector, step);
  }
  // With the human cursor, the adapter zooms the page itself; testreel's zoom needs its own cursor events.
  const clickZoom = Boolean(cursor) && ['click', 'clickResponse'].includes(step.action) && step.zoom > 1;
  if (clickZoom) await cursor.zoom(await boxCenter(locator(page, selector)), step.zoom);
  if (cursor && selector && POINTER_ACTIONS.includes(step.action)) await cursor.moveTo(locator(page, selector));
  const zoom = cursor ? undefined : step.zoom;
  let includesBuiltInPause = false;
  switch (step.action) {
    case 'wait': await recorder.wait(step.ms ?? 1000); includesBuiltInPause = true; break;
    case 'click': await recorder.click(selector, { timeout: step.timeout, zoom, zoomOut: step.zoomOut }); includesBuiltInPause = true; break;
    case 'type': await recorder.type(selector, resolveVars(step.text), { delay: step.delay, clear: step.clear, timeout: step.timeout }); includesBuiltInPause = true; break;
    case 'fill': await recorder.fill(selector, resolveVars(step.text), { timeout: step.timeout }); includesBuiltInPause = true; break;
    case 'hover': await recorder.hover(selector, { timeout: step.timeout }); includesBuiltInPause = true; break;
    case 'scroll': await recorder.scroll({ x: step.x, y: step.y, scrollSpeed: step.scrollSpeed }); includesBuiltInPause = true; break;
    case 'zoom':
      if (cursor) {
        const point = selector ? await boxCenter(locator(page, selector)) : step.x !== undefined ? { x: step.x, y: step.y } : null;
        await cursor.zoom(point, step.scale ?? 2, step.duration ?? 600);
      } else {
        await recorder.zoom({ selector, scale: step.scale, x: step.x, y: step.y, duration: step.duration });
        includesBuiltInPause = true;
      }
      break;
    case 'keyboard': await recorder.keyboard(step.key); includesBuiltInPause = true; break;
    case 'navigate': await recorder.navigate(resolveVars(step.url)); includesBuiltInPause = true; break;
    case 'screenshot': await recorder.screenshot(step.name); includesBuiltInPause = true; break;
    case 'clear': await recorder.fill(selector, '', { timeout: step.timeout }); includesBuiltInPause = true; break;
    case 'select':
      await recorder.hover(selector, { timeout: step.timeout });
      await locator(page, selector).selectOption(step.value);
      break;
    case 'upload': {
      const visual = step.visualSelector ? locatorText(step.visualSelector) : selector;
      await prepareSelector(page, visual, step);
      if (cursor) await cursor.moveTo(locator(page, visual));
      await locator(page, selector).waitFor({ state: 'attached', timeout: step.timeout ?? 8000 });
      await recorder.hover(visual, { timeout: step.timeout });
      await locator(page, selector).setInputFiles(Array.isArray(step.files) ? step.files.map(resolveVars) : resolveVars(step.files));
      break;
    }
    case 'check':
    case 'uncheck':
      await recorder.hover(selector, { timeout: step.timeout });
      if (cursor) await cursor.ripple();
      {
        // Under pinch zoom Playwright's hit test misreads the zoomed view; the box and click are still exact.
        const force = (cursor?.scale ?? 1) > 1.01;
        if (step.action === 'check') await locator(page, selector).check({ force });
        else await locator(page, selector).uncheck({ force });
      }
      break;
    case 'clickResponse': {
      const responsePromise = page.waitForResponse(
        (response) => response.url().includes(resolveVars(step.urlPattern)) &&
          (!step.method || response.request().method() === step.method),
        { timeout: step.timeout ?? 10000 },
      );
      const [, response] = await Promise.all([
        recorder.click(selector, { timeout: step.timeout, zoom, zoomOut: step.zoomOut }),
        responsePromise,
      ]);
      includesBuiltInPause = true;
      if (step.status !== undefined && response.status() !== step.status) {
        throw new Error(`response status ${response.status()} did not equal ${step.status}`);
      }
      break;
    }
    case 'assert': await assertStep(page, step); break;
    case 'if': {
      const branch = await conditionMatches(page, step.condition) ? step.then : (step.else ?? []);
      for (const nested of branch ?? []) await executeStep(recorder, nested, cursor);
      break;
    }
    case 'waitForNetwork':
      await page.waitForResponse((response) => response.url().includes(resolveVars(step.urlPattern)), {
        timeout: step.timeout ?? 10000,
      });
      break;
    case 'hideCursor': await (cursor ? cursor.hide() : hideCursor(page)); break;
    case 'showCursor': await (cursor ? cursor.show() : showCursor(page)); break;
    default: throw new Error(`Unknown action ${step.action}.`);
  }
  if (clickZoom && step.zoomOut !== false) cursor.zoomOutPending = true;
  if (step.action !== 'wait') {
    const requiredPause = step.pauseAfter ?? 500;
    const remainingPause = includesBuiltInPause ? Math.max(0, requiredPause - 500) : requiredPause;
    if (remainingPause) await page.waitForTimeout(remainingPause);
  }
}

/** Browser context options every recording of a definition uses. */
export function contextOptions(definition, state) {
  return {
    viewport: definition.viewport,
    colorScheme: definition.colorScheme ?? 'light',
    locale: definition.locale,
    timezoneId: definition.timezoneId,
    storageState: state,
    extraHTTPHeaders: definition.headers,
  };
}

/**
 * The sign-in state a recording starts from: the saved state, after the definition's off-camera setup steps when it has
 * any. Returns the state and the scroll position the setup ended at. A saved state that is not there is an error, since the
 * recording would show the sign-in page.
 */
export async function prepareState(browser, definition) {
  const candidate = definition.storageState ? path.resolve(resolveVars(definition.storageState)) : undefined;
  if (candidate && !fs.existsSync(candidate)) {
    throw new Error(`The saved sign-in ${candidate} does not exist. Create it, correct "storageState", or add "authRefresh", which signs in and saves it.`);
  }
  const state = candidate;
  if (!definition.setup) return { state, setupScroll: null };
  const setupContext = await browser.newContext(contextOptions(definition, state));
  try {
    if (definition.cookies?.length) await setupContext.addCookies(definition.cookies);
    const setupPage = await setupContext.newPage();
    await setupPage.goto(resolveVars(definition.setup.url ?? definition.url), { waitUntil: 'load', timeout: 20_000 });
    if (definition.localStorage && Object.keys(definition.localStorage).length) {
      await setupPage.evaluate((entries) => {
        for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
      }, definition.localStorage);
      await setupPage.reload({ waitUntil: 'load', timeout: 20_000 });
    }
    for (const step of definition.setup.steps ?? []) await setupStep(setupPage, step);
    const setupScroll = await setupPage.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
    return { state: await setupContext.storageState(), setupScroll };
  } finally {
    await setupContext.close();
  }
}

/** Open the page a recording starts on: local storage, the address, the scroll position of the setup, and the ready selector. */
export async function openTarget(page, definition, setupScroll) {
  if (!definition.setup && definition.localStorage && Object.keys(definition.localStorage).length) {
    await page.goto(resolveVars(definition.url), { waitUntil: 'commit', timeout: 20_000 });
    await page.evaluate((entries) => {
      for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
    }, definition.localStorage);
    await page.reload({ waitUntil: 'load', timeout: 20_000 });
  } else {
    await page.goto(resolveVars(definition.url), { waitUntil: 'load', timeout: 20_000 });
  }
  if (setupScroll) await page.evaluate((position) => window.scrollTo(position.x, position.y), setupScroll);
  if (definition.waitForSelector) {
    await locator(page, definition.waitForSelector).waitFor({ state: 'visible', timeout: 10_000 });
  }
}

export async function recordDefinition(definitionPath, options = {}) {
  const definition = typeof definitionPath === 'string'
    ? readDefinition(definitionPath) : applyRecordingPreset(structuredClone(definitionPath));
  const outputDir = options.outputDir ?? './testreel-output';
  fs.mkdirSync(outputDir, { recursive: true });
  if (options.clean) cleanOutput(outputDir);
  const cursorMode = cursorSettings(definition);
  if (cursorMode.enabled && !cursorMode.human && cursorMoves(definition.steps) > LINEAR_MOVE_LIMIT) {
    throw new Error(`cursor.motion "linear" supports at most ${LINEAR_MOVE_LIMIT} cursor moves per recording; `
      + 'testreel drops the cursor, chrome, and background beyond that. Use the default "human" motion or split the recording.');
  }
  if (definition.zoom === false && zooms(definition.steps)) {
    throw new Error('This definition sets "zoom": false (App Store previews show the app at its own scale); remove its zoom steps.');
  }
  const sharpBlocker = sharpCaptureBlocker(definition, cursorMode);
  if (sharpBlocker && definition.quality?.capture === 'sharp') {
    throw new Error(`quality.capture "sharp" is not available here: ${sharpBlocker}.`);
  }
  const sharp = !sharpBlocker;
  const layout = sharp ? stageLayout(definition) : null;
  if (!sharp && definition.quality?.capture !== 'standard') {
    console.log(`[recorder] standard capture: ${sharpBlocker}.`);
  }
  const browser = await chromium.launch({ headless: options.headless ?? true });
  try {
    const { state, setupScroll } = await prepareState(browser, definition);
    const viewport = definition.viewport ?? { width: 1280, height: 720 };
    const name = path.basename(typeof definitionPath === 'string' ? definitionPath : 'recording', '.json');
    // Sharp capture renders the same CSS layout at the scale that fills the stage, so text is drawn at output size.
    const context = await browser.newContext({
      ...contextOptions(definition, state),
      viewport,
      ...(sharp ? { deviceScaleFactor: layout.scale } : { recordVideo: { dir: outputDir, size: viewport } }),
    });
    const stagePng = sharp ? await renderStage(browser, layout, path.join(outputDir, `${name}-stage.png`)) : null;
    if (cursorMode.human) await HumanCursor.install(context, cursorMode.options);
    if (!definition.setup && definition.cookies?.length) await context.addCookies(definition.cookies);
    const videoStartedAt = Date.now();
    const page = await context.newPage();
    const cursor = cursorMode.human ? new HumanCursor(page, viewport, definition.steps, cursorMode.options) : null;
    await openTarget(page, definition, setupScroll);
    // testreel's recorder runs the actions; with sharp capture it gets a stand-in video and draws nothing itself.
    const capturePath = sharp ? capturePathFor(outputDir, name) : null;
    if (sharp) page.video = () => ({ saveAs: async () => {}, delete: async () => {}, path: async () => capturePath });
    const recorder = await recordPage(page, {
      outputDir,
      name,
      cursor: cursorMode.human ? false : definition.cursor,
      chrome: sharp ? undefined : definition.chrome,
      background: sharp ? undefined : definition.background,
      speed: sharp ? undefined : definition.speed,
      outputFormat: sharp ? 'webm' : definition.outputFormat ?? 'mp4',
      keepIntermediates: definition.keepIntermediates,
      videoStartedAt,
    });
    const capture = sharp ? await startCapture(context, page, layout, stagePng, capturePath) : null;
    try {
      for (const step of definition.steps ?? []) await executeStep(recorder, step, cursor);
      if (cursor?.zoomOutPending) await cursor.zoom(null, 1);
    } catch (error) {
      // A failed step ends the take; the encoder is stopped so no capture process outlives it.
      await capture?.stop().catch(() => {});
      throw error;
    }
    if (capture) {
      const { frames } = await capture.stop();
      console.log(`[recorder] sharp capture: ${frames} frames at ${layout.output.width}x${layout.output.height} `
        + `(page drawn at ${layout.scale.toFixed(3)}x).`);
    }
    const watch = watchTestreelFailures();
    let result;
    try {
      result = await recorder.stop();
    } finally {
      watch.stop();
    }
    if (watch.failures.length) {
      throw new Error(`testreel ${watch.failures.join('; ')}. The capture lacks its cursor, frame, or speed treatment.`);
    }
    if (sharp) fs.rmSync(stagePng, { force: true });
    return sharp ? { ...result, video: capturePath } : result;
  } finally {
    await browser.close();
  }
}
