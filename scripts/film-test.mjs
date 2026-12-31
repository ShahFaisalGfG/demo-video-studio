// Tests for film mode. self-test.mjs runs them; `node film-test.mjs` runs them alone.
//
// Movement is checked without a browser, then a small page is filmed, drawn, checked, and built into a video twice: once
// with a short voice and once with one that is longer than its clip.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import ffmpegPath from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';
import { browsersDir, demoVideoHome } from './lib/npm-env.mjs';

process.env.PLAYWRIGHT_BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH ?? browsersDir(demoVideoHome());
const { FILM_FPS, MAX_POINTER_STEP, cameraBetween, ease, followView, pointerPath, scrollPlan, typingTimes, viewOn } = await import('./lib/film-motion.mjs');
const { seededRandom } = await import('./lib/human-cursor.mjs');
const { captureScale, captureTake, forbiddenWords, readTake, takeFingerprint, takeMatches } = await import('./lib/film-capture.mjs');
const { frameAt, phraseTime, scheduleTake } = await import('./lib/film-schedule.mjs');
const { applyWords, openFilmRenderer } = await import('./lib/film-render.mjs');
const { checkFlight, planCard, planFlight, readFlight, writeWind } = await import('./lib/film-flight.mjs');
const { ICONS } = await import('./lib/flight-icons.mjs');
const { cameraAt: flightCamera, crossesNames, eyeOf, linePieces, meetingLines, onPicture, placeLights } = await import('./lib/flight-motion.mjs');
const { splitWords } = await import('./lib/text-words.mjs');
const { sentenceCaptions } = await import('./lib/word-timings.mjs');
const { changedWords } = await import('./lib/film-compositor.mjs');
const { TREMBLE_LIMIT, checkClip, checkTimeline, measureTremble } = await import('./lib/film-check.mjs');
const { buildVideo, mixSound, readTable, sceneDefinition } = await import('./lib/film-assemble.mjs');
const { mediaMs, savedFor, spaceSentences } = await import('./lib/film-voice.mjs');
const { withLock } = await import('./lib/media-files.mjs');
const { definitionHash, readDefinition } = await import('./lib/presets.mjs');

const SIZE = { width: 640, height: 360 };
const rows = Array.from({ length: 40 }, (_, index) => `<p><button id="row${index + 1}">Row ${index + 1}</button> ${index * 37} orders</p>`).join('');
const PAGE = `<!doctype html><style>body{margin:0;background:#101a2e;color:#dfe8f6;font:15px Arial}#list{height:220px;overflow:auto;border:1px solid #456}
  button{background:#1d4ed8;color:#fff;border:0;padding:6px}button:hover{background:#60a5fa}</style><h1 id="title">Orders</h1><input id="search">
  <button id="load">Load</button><div id="list">${rows}</div><script>document.getElementById('load').onclick = () => {
  const title = document.getElementById('title'); title.setAttribute('aria-busy', 'true'); title.textContent = 'Loading';
  setTimeout(() => { title.removeAttribute('aria-busy'); title.textContent = 'Loaded'; }, 500); };</script>`;

/** A page longer than its window, under a fixed header. */
const LONG_PAGE = `<!doctype html><style>body{margin:0;background:#101a2e;color:#dfe8f6;font:15px Arial}header{position:fixed;inset:0 0 auto;height:40px;
  background:#ff0000}main{height:3000px;position:relative}main>*{position:absolute;left:100px;width:300px;height:100px;border:0}#early{top:900px;background:#00ff00}
  #late{top:2200px;background:#0000ff;color:#fff}#badge{position:fixed;left:0;bottom:0;width:60px;height:60px;background:#ffffff}</style><header></header>
  <main><button id="early">Early</button><button id="late" onclick="this.outerHTML = '<div id=late></div>'">Late</button></main><div id="badge"></div>`;

/** A page with a panel to open, a preview in a frame, a fixed header, and a clock of its own. */
const FRAME_PAGE = `<!doctype html><style>body{margin:0;height:2600px;background:#101a2e;color:#dfe8f6;font:15px Arial}header{position:sticky;top:0;height:60px;background:#345}
  #panel,#rows{position:absolute;left:40px}#panel{top:100px}#rows{top:1500px}iframe{width:300px;height:120px;border:0;background:#fff}</style><header>Tours</header>
  <button id="open" onclick="document.getElementById('panel').hidden = false">Open</button><p id="age"></p>
  <div id="panel" hidden><iframe title="Preview" sandbox="" srcdoc="<p id=hello style='margin:400px 20px 200px'>Hello Sam</p>"></iframe></div><h2 id="rows">Rows</h2>
  <script>const opened = Date.now(); const age = document.getElementById('age');
  setInterval(() => { const text = Date.now() - opened < 60000 ? 'Live' : 'Old'; if (age.textContent !== text) age.textContent = text; }, 50);</script>`;

/** A page whose targets are hard to reach: in a frame and in a component below the window, in a table read from the right, and in a date field. */
const DEEP_PAGE = `<!doctype html><style>body{margin:0;height:3400px;background:#101a2e;color:#dfe8f6;font:15px Arial}body>*{position:absolute;left:40px}
  iframe{top:1500px;width:300px;height:160px;border:0;background:#fff}</style><input id="day" type="date" style="top:40px"><p id="said" style="top:80px"></p>
  <p id="letters" style="top:120px"><b>S</b><span>ec</span><i>ret</i></p>
  <div id="sheet" dir="rtl" style="top:200px;width:300px;overflow-x:auto"><div style="width:1200px">Sheet</div></div>
  <iframe srcdoc="<body style='margin:0;height:900px'><button id=go style='position:absolute;top:600px;left:20px' onclick='document.body.append(&quot;Went&quot;);this.textContent=&quot;Done&quot;'>Go</button><p style='position:absolute;top:700px'>Hidden word</p>"></iframe>
  <div id="host" style="top:2600px"></div><p style="top:900px">Passing</p><script>
  document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML = '<div style="height:90px;overflow:auto"><div style="height:600px"></div><button id="deep" onclick="this.textContent = 1">Deep</button></div>';
  let turn = 0; window.blink = () => { const said = document.getElementById('said'); setTimeout(() => { said.textContent = 'Blinked'; }, 250); setTimeout(() => { said.textContent = ''; }, 700); };
  document.getElementById('day').addEventListener('change', window.blink);</script>`;

/** Two lights with their steps, an opening, and a close; every word is timed at 300 ms. */
const FLIGHT = { colors: { line: '#e9b44c' }, lights: [
  { id: 'plan', name: 'PLAN', symbol: 'lens', color: '#a9c6ff', steps: [{ text: 'The list', icon: 'list' }, { text: 'The check', icon: 'check' }] },
  { id: 'ship', name: 'SHIP', symbol: 'plane', steps: [{ text: 'Packed', icon: 'book' }, { text: 'On its way', icon: 'send' }, { text: 'It rings', icon: 'tell' }] }],
parts: [{ id: 'P1', show: 'gather', at: 'Two', narration: 'This is the work. Two parts.' },
  { id: 'P2', show: 'plan', at: 'plan', steps: ['list', 'check'], narration: 'First I plan. I read the list and I check it.' },
  { id: 'P3', show: 'ship', at: 'ship', steps: ['pack', 'send', null], narration: 'Then I ship. I pack it and I send it.' },
  { id: 'P4', show: 'circle', run: 'whole', dive: 'start', narration: 'That is the whole work. Let us start.' }] };
const timed = (text, from = 0) => text.split(' ').map((word, index) => ({ text: word, start: from + index * 0.3, end: from + index * 0.3 + 0.24 }));

function definitionFor(url) {
  return { motion: 'film', url, viewport: { width: 800, height: 450 }, outputSize: SIZE, colorScheme: 'dark',
    film: { captureScale: 1.2, forbid: ['Internal'] },
    steps: [
      { action: 'click', selector: '#load', narration: 'First load the orders.', cue: 'load' },
      { action: 'type', selector: '#search', text: 'row' },
      { action: 'click', selector: '#row25', narration: 'Then open one of them.', camera: { scale: 1.4 } },
    ] };
}

/** Words of a voice spread evenly over its length. */
function evenWords(text, seconds) {
  const words = text.split(' ');
  return words.map((word, index) => ({ text: word, start: (index * seconds) / words.length, end: ((index + 1) * seconds) / words.length }));
}

function checkMovement() {
  const random = seededRandom(3);
  for (const distance of [120, 700, 1700]) {
    const move = pointerPath({ x: 0, y: 0 }, { x: distance, y: distance / 3 }, random);
    const frames = Math.round((move.ms * FILM_FPS) / 1000);
    const points = Array.from({ length: frames + 1 }, (_, index) => move.at(index / frames));
    const steps = points.slice(1).map((point, index) => Math.hypot(point.x - points[index].x, point.y - points[index].y));
    assert.ok(steps[0] < 0.5 && steps.at(-1) < 0.5, 'a pointer move starts and lands at speed zero');
    assert.ok(Math.max(...steps) <= MAX_POINTER_STEP, 'a pointer move keeps under its speed limit');
    assert.ok(Math.hypot(points.at(-1).x - distance, points.at(-1).y - distance / 3) < 0.01, 'a pointer move ends on its target');
    assert.ok(points.every((point) => point.x <= distance + 0.01), 'a pointer move does not overshoot');
  }
  assert.ok(ease(0.001) < 1e-7 && 1 - ease(0.999) < 1e-7, 'the curve is flat at both ends');
  const [wide, close] = [{ x: 320, y: 180, scale: 1 }, viewOn({ x: 600, y: 300 }, 1.4, SIZE)];
  const target = { x: close.x, y: close.y };
  assert.ok(close.x + SIZE.width / close.scale / 2 <= SIZE.width + 0.01, 'a view stays on the stage');
  const views = Array.from({ length: 61 }, (_, index) => cameraBetween(wide, close, index / 60));
  assert.ok(views.every((view, index) => !index || (view.scale >= views[index - 1].scale && Math.abs(target.x - view.x) <= Math.abs(target.x - views[index - 1].x) + 0.01)),
    'a camera move goes one way');
  assert.equal(followView(close, target, SIZE), null, 'the camera rests while the target is in the inner part');
  assert.ok(followView({ x: 230, y: 130, scale: 1.4 }, { x: 620, y: 330 }, SIZE), 'the camera follows a target that leaves it');
  const { shares } = scrollPlan(900);
  assert.ok(shares[0] < 0.001 && shares.at(-1) === 1 && shares.every((share, index) => !index || share > shares[index - 1]), 'a scroll is eased');
  const keys = typingTimes('two words', seededRandom(5));
  const gaps = keys.slice(1).map((time, index) => time - keys[index]);
  assert.ok(new Set(gaps).size > 4 && gaps[3] > Math.min(...gaps), 'typing is uneven and rests between words');
  assert.deepEqual(forbiddenWords('A demonstration of Demo and row.example', ['demo', '.example', 'stage']), ['demo', '.example']);
}

/** A frame that crosses the socket as its changed words arrives as it was. */
function checkWords() {
  const random = seededRandom(9);
  const last = Uint32Array.from({ length: 5000 }, () => Math.floor(random() * 4));
  const next = last.map((value, index) => (index % 700 < 90 && random() < 0.6 ? value + 1 : value));
  const picture = last.slice();
  const message = changedWords(next, last, new Uint32Array(20000));
  applyWords(Buffer.from(message.slice().buffer), picture);
  assert.deepEqual(picture, next);
  assert.ok(message.length < next.length / 2, 'only what changed is sent');
  assert.equal(changedWords(next, next, new Uint32Array(8)).length, 0);
}

function checkPauses(root) {
  const file = path.join(root, 'pauses.wav');
  execFileSync(ffmpegPath, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', "sine=frequency=300:duration=3,volume='if(between(t,1,1.1),0,1)':eval=frame", '-ar', '24000', '-ac', '1', file]);
  const words = [{ text: 'One.', start: 0, end: 1 }, { text: 'Two', start: 1.1, end: 2 }, { text: 'three.', start: 2, end: 3 }];
  const spaced = spaceSentences(file, words, 600);
  assert.deepEqual(spaced.map((word) => word.start), [0, 1.6, 2.5], 'a sentence starts after its pause, and only a sentence');
  assert.ok(Math.abs(mediaMs(file) - 3500) < 5, 'the recording is longer by the pause');
  assert.equal(spaceSentences(file, spaced, 400), spaced, 'a longer pause stays');
}

function checkShared(root) {
  fs.writeFileSync(path.join(root, 'shared.json'), JSON.stringify({ motion: 'film', film: { push: 0.02, forbid: ['x'] }, viewport: { width: 10, height: 10 } }));
  const file = path.join(root, 'one.recording.json');
  fs.writeFileSync(file, JSON.stringify({ extends: 'shared.json', film: { push: 0 }, steps: [] }));
  assert.deepEqual(readDefinition(file), { film: { push: 0, forbid: ['x'] }, steps: [], motion: 'film', viewport: { width: 10, height: 10 } });
  const before = definitionHash(file);
  fs.writeFileSync(path.join(root, 'shared.json'), JSON.stringify({ motion: 'film' }));
  assert.notEqual(definitionHash(file), before, 'a change in the shared file counts');
}

async function checkTake(definition, root) {
  const directory = path.join(root, 'captures', 'clip');
  const take = await captureTake(definition, directory);
  const [load, search, row] = take.steps;
  assert.equal(load.cursor, 'pointer');
  assert.equal(search.typed.length, 3, 'typing has a picture for each character');
  assert.ok(row.scroll.plates.length >= 48 && row.scroll.plates.length === Math.round((row.scroll.ms * FILM_FPS) / 1000), 'a container scroll has a picture for each frame');
  assert.ok(new Set(row.scroll.plates).size > row.scroll.plates.length * 0.7, 'the pictures of a scroll differ');
  assert.equal(readTake(directory).fingerprint, takeFingerprint(definition));
  const moved = structuredClone(definition);
  moved.steps[2].camera.scale = 1.2;
  moved.steps[2].narration = 'Another line.';
  moved.film.pointer = { restMs: 900 };
  assert.equal(takeFingerprint(moved), takeFingerprint(definition), 'movement and words need no new take');
  moved.steps[0].selector = '#title';
  assert.notEqual(takeFingerprint(moved), takeFingerprint(definition), 'another target needs a new take');
  await assert.rejects(captureTake({ ...definition, film: { ...definition.film, forbid: ['Orders'] } }, directory), /must not be seen/);
  assert.equal(readTake(directory).fingerprint, take.fingerprint, 'a failed take leaves the earlier one');
  return take;
}

/** Colour of a plate at a place of the page, as red, green, and blue. */
function plateColor(take, plate, { x, y }) {
  return [...execFileSync(ffmpegPath, ['-loglevel', 'error', '-f', 'image2', '-pattern_type', 'none', '-i', path.join(take.directory, take.plates[plate]), '-vf',
    `crop=2:2:${Math.round(x * take.scale)}:${Math.round(y * take.scale)},scale=1:1`, '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'])];
}

/** A window that scrolls is filmed as the viewer sees it, also when the clip starts further down the page. */
async function checkWindow(url, root) {
  const definition = { motion: 'film', url, viewport: { width: 800, height: 450 }, outputSize: SIZE,
    film: { captureScale: 1.2, startAt: '#early', css: '#badge{display:none}', pointer: { from: { x: 500, y: 300 } } },
    steps: [{ action: 'spotlight', selector: '#early', narration: 'This one is early.', camera: { scale: 1.3 } },
      { action: 'camera', camera: 'page' }, { action: 'click', selector: '#late', narration: 'That one is late.' }] };
  const take = await captureTake(definition, path.join(root, 'captures', 'window'));
  const near = (color, wanted) => color.every((value, index) => Math.abs(value - wanted[index]) < 12);
  const click = take.steps.at(-1);
  const [first, last] = [0, take.plates.length - 1];
  for (const plate of [first, click.scroll.plates[Math.floor(click.scroll.plates.length / 2)], last]) {
    assert.ok(near(plateColor(take, plate, { x: 700, y: 10 }), [255, 0, 0]), 'a fixed header stays at the top of every picture');
  }
  assert.ok(near(plateColor(take, first, { x: 110, y: 225 }), [0, 255, 0]), 'the clip starts at the element it names');
  assert.ok(near(plateColor(take, first, { x: 20, y: 430 }), [16, 26, 46]), 'a style of the recording hides the badge');
  assert.ok(near(plateColor(take, last, { x: click.box.x + 8, y: click.box.y + 8 }), [0, 0, 255]), 'the target is where the log says');
  assert.deepEqual([click.cursor, click.cursorAfter], ['pointer', 'default'], 'the pointer changes with the page under it');
  const timeline = scheduleTake(take, definition);
  assert.deepEqual(checkTimeline(timeline).problems, []);
  assert.deepEqual({ x: timeline.pointer.origin.x, y: timeline.pointer.origin.y }, { x: 500, y: 300 }, 'the pointer starts where it is told');
  const [spot] = timeline.spotlights;
  assert.ok(spot.at < timeline.views[0].at + timeline.views[0].ms, 'a spotlight comes up while the camera moves in');
  const back = await captureTake({ ...definition, steps: [{ action: 'click', selector: '#late', to: '#early' }] }, path.join(root, 'captures', 'window-back'));
  assert.ok(near(plateColor(back, back.steps[0].after, { x: 110, y: 225 }), [0, 255, 0]), 'a click with `to` ends with that element in the middle');
}

/** Steps off camera, a target inside a frame, evidence, and a heading below a header that stays. */
async function checkPrepared(url, root) {
  const definition = { motion: 'film', url, viewport: { width: 800, height: 450 }, outputSize: SIZE,
    film: { captureScale: 1.2, before: [{ action: 'click', selector: '#open' }] },
    evidence: [{ name: 'greeting', selector: 'iframe >>> #hello', text: 'Sam', afterStep: 0 }, { name: 'page', selector: '#age', text: 'Live' }],
    steps: [{ action: 'point', selector: 'iframe >>> #hello', narration: 'Here is the greeting.' },
      { action: 'scroll', to: '#rows', align: 'top', narration: 'These are the rows.' }, { action: 'point', selector: '#rows', reveal: false }] };
  const directory = path.join(root, 'captures', 'prepared');
  const take = await captureTake(definition, directory);
  const [greeting, , rows] = take.steps;
  assert.equal(take.steps.length, 3, 'steps off camera are not in the take');
  assert.ok(greeting.box.y > 100 && greeting.box.y + greeting.box.height < 220, 'an element in a frame is scrolled to and placed on the page');
  assert.ok(greeting.scroll.distance > 100, 'the scroll happens inside the frame');
  assert.ok(Math.abs(rows.box.y - 84) < 2, 'a heading comes to rest below the header, not behind it');
  assert.notEqual(takeFingerprint({ ...definition, evidence: [] }), take.fingerprint, 'other evidence needs a new take');
  const wrong = { ...definition, evidence: [{ name: 'greeting', selector: 'iframe >>> #hello', text: 'Alex' }] };
  await assert.rejects(captureTake(wrong, directory), /evidence "greeting": reads "Hello Sam"/);
}

/** Targets that a scroll of the page alone does not reach, fields that take no typing, and words that show only for a moment. */
async function checkDeep(url, root) {
  const base = { motion: 'film', url, viewport: { width: 800, height: 450 }, outputSize: SIZE, film: { captureScale: 1 } };
  const directory = path.join(root, 'captures', 'deep');
  const film = (steps, settings = {}) => captureTake({ ...base, film: { ...base.film, ...settings }, steps }, directory);
  const inside = ({ box }) => box.y > 0 && box.y + box.height < 450;
  const reached = await film([{ action: 'fill', selector: '#day', text: '2027-01-31' }, { action: 'assert', kind: 'value', selector: '#day', value: '2027-01-31' },
    { action: 'click', selector: 'iframe >>> #go', readySelector: 'iframe >>> text=Went' }, { action: 'click', selector: '#deep' },
    { action: 'assert', kind: 'text', selector: '#deep', text: '1' }]);
  assert.ok(reached.steps.every(inside), 'every target is in the picture when it is clicked');
  const aside = await film([{ action: 'scroll', selector: '#sheet', x: -300 }]);
  assert.equal(aside.steps[0].scroll.distance, 300, 'a table that reads from right to left scrolls');
  await assert.rejects(film([{ action: 'type', selector: '#day', text: '2027' }]), /date field takes no typed text/);
  await assert.rejects(film([{ action: 'click', selector: '#deep', reveal: false }]), /outside the picture/);
  await assert.rejects(film([], { forbid: ['Secret'] }), /"Secret" in "Secret"/, 'a word made of several elements');
  await film([], { forbid: ['Hidden word', 'Passing', 'Blinked'] });
  await assert.rejects(film([{ action: 'scroll', y: 1450 }], { forbid: ['Passing'] }), /must not be seen/, 'a word that passes in a scroll');
  await assert.rejects(film([{ action: 'click', selector: 'iframe >>> #go' }], { forbid: ['Done'] }), /must not be seen/, 'a word in a frame');
  await assert.rejects(film([{ action: 'fill', selector: '#day', text: '2027-01-31', settleMs: 1 }, { action: 'wait', live: true, ms: 1500 }], { forbid: ['Blinked'], quietMs: 0 }),
    /must not be seen/, 'a word that shows for a moment');
}

/** A take never replaces other files, and it is filmed again when anything that decides about its pictures changes. */
async function checkFolders(take, definition, root) {
  const other = path.join(root, 'captures', 'other');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'notes.txt'), 'mine');
  await assert.rejects(captureTake(definition, other), /belong to no take/);
  assert.equal(fs.readFileSync(path.join(other, 'notes.txt'), 'utf8'), 'mine');
  assert.ok(takeMatches(take, definition));
  for (const film of [{ forbid: ['Another'] }, { loading: ['.busy'] }, { captureScale: 2 }]) {
    assert.ok(!takeMatches(take, { ...definition, film: { ...definition.film, ...film } }), `${Object.keys(film)} needs a new take`);
  }
  assert.ok(takeMatches({ ...take, details: undefined }, { ...definition, film: { ...definition.film, forbid: ['Another'] } }), 'a take of an earlier version stays good');
  const { captureScale: _, ...film } = definition.film;
  const plain = { ...definition, film };
  const scaled = (size) => captureScale({ ...plain, film: { ...film, ...size } }, definition.viewport);
  assert.equal(scaled({ size: { width: 1280, height: 720 }, fullSize: { width: 2560, height: 1440 } }), scaled({ size: { width: 2560, height: 1440 } }), 'a draft is filmed as sharp as its video needs');

  const lock = path.join(root, 'work.lock');
  await withLock(lock, 'this', () => assert.rejects(withLock(lock, 'this', () => {}), /Another run/));
  fs.writeFileSync(lock, '999999999');
  assert.equal(await withLock(lock, 'this', () => 'done'), 'done', 'the lock of a stopped run is taken over');
  assert.ok(!fs.existsSync(lock));
}

/** Tables with names, numbers, and timings that must not pass, or must count. */
function checkTable(root) {
  const recording = path.join(root, 'table.recording.json');
  fs.writeFileSync(recording, JSON.stringify({ motion: 'film', url: 'http://127.0.0.1', film: { timing: { holdMs: 70 } }, steps: [] }));
  const read = (table) => {
    fs.writeFileSync(path.join(root, 'odd.film.json'), JSON.stringify({ scenes: [{ id: 'one', recording: 'table.recording.json' }], ...table }));
    return readTable(path.join(root, 'odd.film.json'));
  };
  for (const id of ['..', 'a.', 'a/b']) assert.throws(() => read({ scenes: [{ id, card: {} }] }), /scene name/);
  assert.throws(() => read({ scenes: [{ id: 'Intro', card: {} }, { id: 'intro', card: {} }] }), /Two scenes/);
  assert.throws(() => read({ audio: { lufs: '-14,volume=2' } }), /number from -70 to -5 for "audio\.lufs"/);
  assert.throws(() => read({ fps: '60' }), /"fps"/);
  assert.throws(() => read({ size: { width: 641, height: 360 } }), /even number/);
  const table = read({ film: { timing: { holdMs: 900, restMs: 40 } } });
  const { timing } = sceneDefinition(table, table.scenes[0]).film;
  assert.deepEqual([timing.holdMs, timing.restMs], [70, 40], 'timing in the table counts where the definition says nothing');
}

/** Lines without a picture of their own, scripts without spaces, and spotlights that follow each other. */
function checkPlans() {
  const take = (steps) => ({ viewport: { width: 800, height: 450 }, steps });
  const box = (y) => ({ x: 40, y, width: 200, height: 40 });
  const plan = (steps, entries, options) => scheduleTake(take(entries), { outputSize: SIZE, film: {}, steps }, options);
  const parts = ['First line.', 'Second line.', 'Third line.'].map((text) => ({ words: timed(text), durationMs: 700 }));
  const spoken = plan([{ action: 'wait', narration: 'First line.' }, { action: 'assert', narration: 'Second line.' }, { action: 'wait', narration: 'Third line.' }],
    [{ place: [0], action: 'wait', after: 0 }, { place: [2], action: 'wait', after: 0 }], { voice: { parts } });
  assert.deepEqual(spoken.voice.map(({ part }) => part), [0, 1, 2], 'a check with a line is spoken in its place');
  assert.ok(spoken.voice.every(({ at }, index, all) => !index || at >= all[index - 1].at + 700));

  const chinese = splitWords('打开设置页面，然后点击保存按钮。').map((text, index) => ({ text, start: index * 0.3, end: index * 0.3 + 0.25 }));
  assert.ok(chinese.length > 4);
  assert.equal(phraseTime('保存按钮', chinese), chinese.find(({ text }) => text.startsWith('保存')).start * 1000, 'a phrase is found in a script without spaces');
  assert.equal(phraseTime('हिन्दी', [{ text: 'यह', start: 0 }, { text: 'हिन्दी।', start: 1 }]), 1000);

  const spots = (...more) => plan([{ action: 'spotlight', selector: '#a', narration: 'Look at this.' }, { action: 'spotlight', selector: '#b', narration: 'And at that.', ...more[0] }],
    [{ place: [0], action: 'spotlight', box: box(40), after: 0 }, { place: [1], action: 'spotlight', box: box(240), after: more[1] ?? 0, scroll: more[2] }],
    { voice: { words: timed('Look at this. And at that.'), durationMs: 2000 } });
  const two = spots();
  const dims = Array.from({ length: two.frames }, (_, index) => frameAt(two, index).spotlight);
  const lit = [dims.findIndex(Boolean), dims.findLastIndex(Boolean)];
  assert.ok(dims.slice(lit[0] + 30, lit[1] - 30).every((spot) => Math.abs(spot.dim - 0.55) < 1e-6), 'the page stays dark from one spotlight to the next');
  assert.ok(dims.some((spot) => spot && spot.y > 60 && spot.y < 220), 'the spotlight moves on to the next place');
  assert.throws(() => spots({ until: 'nowhere' }), /end of the spotlight "nowhere" is not in its narration/);
  const scrolled = spots({}, 3, { ms: 500, distance: 300, plates: [1, 2, 3] });
  assert.deepEqual(scrolled.plates.map(({ plate }) => plate), [0, 1, 2, 3], 'the scroll to a spotlight without a camera is in the clip');
  const { at } = scrolled.scrolls[0];
  assert.ok(scrolled.spotlights[0].until <= Math.max(at, scrolled.spotlights[0].at + 1000) + 1 && !scrolled.spotlights[1].from, 'a spotlight is gone when the page scrolls');
}

/** Silence, many sounds, and word times that belong to another recording. */
async function checkSounds(root) {
  const tone = (name, source) => { const file = path.join(root, name); execFileSync(ffmpegPath, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', source, file]); return file; };
  const silent = tone('silent.wav', 'anullsrc=r=48000:cl=mono:d=1');
  const click = tone('click.wav', 'sine=frequency=700:duration=0.1');
  const track = (file, atMs) => ({ file, atMs, fromMs: 0, durationMs: mediaMs(file), fadeIn: 0.01, fadeOut: 0.01, gainDb: 0 });
  const mix = (name, tracks) => mixSound({ audio: {} }, { frames: 60 * 20, fps: 60, scenes: [{ start: 0, tracks }] }, path.join(root, name));
  assert.ok(Math.abs(mediaMs(await mix('quiet.wav', [track(silent, 0)])) - 20_000) < 5, 'a video whose only sound is silent is built');
  assert.ok(Math.abs(mediaMs(await mix('many.wav', Array.from({ length: 130 }, (_, index) => track(click, index * 140)))) - 20_000) < 5, 'many sounds fit into one command');
  const words = path.join(root, 'click.words.json');
  const sound = crypto.createHash('sha256').update(fs.readFileSync(click)).digest('hex');
  fs.writeFileSync(words, JSON.stringify({ sound, words: timed('One.') }));
  assert.equal(savedFor(click).words.length, 1);
  tone('click.wav', 'sine=frequency=300:duration=0.2');
  assert.equal(savedFor(click), null, 'word times are not used for a recording that took the place of another');
}

function checkSchedule(take, definition) {
  const text = definition.steps.filter((step) => step.narration).map((step) => step.narration).join(' ');
  const short = scheduleTake(take, definition, { voice: { durationMs: 3000, words: evenWords(text, 3) } });
  const long = scheduleTake(take, definition, { voice: { durationMs: 30_000, words: evenWords(text, 30) } });
  assert.ok(long.durationMs >= 33_000, 'the last picture holds while a longer voice speaks');
  assert.ok(long.clicks.at(-1).at > short.clicks.at(-1).at + 3000, 'the movement follows the words of the longer voice');
  assert.equal(frameAt(long, long.frames - 1).to, frameAt(short, short.frames - 1).to);
  const cue = 0.4 + (3 * 1) / 9;
  assert.ok(Math.abs(short.moves[0].at / 1000 - cue) < 0.02, 'the pointer sets off at its cue');
  const [move, click] = [short.moves[0], short.clicks[0]];
  assert.ok(click.at - (move.at + move.ms) >= 480, 'the pointer rests before it clicks');
  const page = short.plates.find((plate, index) => index && plate.mixMs);
  const at = (page.at * short.fps) / 1000;
  const [before, first, second] = [at - 1, at, at + 1].map((frame) => frameAt(short, Math.round(frame)));
  assert.ok(first.to === before.to && !first.mix && second.to === page.plate && second.mix > 0 && second.mix < 0.05, 'a mix starts from the picture before it');
  const landing = { ...definition, steps: [definition.steps[0], definition.steps[1], { ...definition.steps[2], arrive: 'one of' }] };
  for (const voice of [{ durationMs: 16_000, words: evenWords(text, 16) }, { parts: [{ durationMs: 3000 }, { durationMs: 2000 }] }]) {
    const timeline = scheduleTake(take, landing, { voice });
    const { at, lands, from } = timeline.sync.at(-1);
    assert.ok(from < at && Math.abs(lands - at) < 40, 'a step with `arrive` is there when its phrase is spoken');
    assert.deepEqual([timeline.warnings, checkTimeline(timeline).problems], [[], []]);
  }
  const rushed = scheduleTake(take, landing, { voice: { durationMs: 3000, words: evenWords(text, 3) } });
  assert.match(rushed.warnings.at(-1), /after "one of"/, 'a step that cannot be there in time says so');
  const still = { ...take, steps: take.steps.map((entry) => (entry.action === 'click' ? { ...entry, after: entry.hover } : entry)) };
  const waits = { ...definition, steps: definition.steps.map((step) => (step.action === 'click' ? { ...step, readySelector: '#there' } : step)) };
  assert.ok(scheduleTake(still, waits).warnings.some((warning) => /changed nothing/.test(warning)), 'a click without a result says so');
  assert.ok(!scheduleTake(take, waits).warnings.some((warning) => /changed nothing/.test(warning)));
  assert.throws(() => scheduleTake(take, { ...definition, steps: [{ ...definition.steps[0], cue: 'nowhere' }, ...definition.steps.slice(1)] },
    { voice: { durationMs: 3000, words: evenWords(text, 3) } }), /cue/);
  assert.throws(() => scheduleTake(take, definition, { voice: { durationMs: 3000, words: evenWords('two words', 3) } }), /words/);
  const parts = scheduleTake(take, definition, { voice: { parts: [{ durationMs: 1500 }, { durationMs: 9000 }] } });
  assert.ok(parts.voice[1].at >= parts.voice[0].at + 1500 && parts.durationMs >= parts.voice[1].at + 12_000);
  for (const timeline of [short, long]) {
    const { problems } = checkTimeline(timeline);
    assert.deepEqual(problems, []);
  }
  const rough = structuredClone(short.moves.map((move) => ({ ...move, path: undefined })));
  const linear = { ...short, moves: rough.map((move, index) => ({ ...move, path: { at: (share) => {
    const from = index ? rough[index - 1].to : short.pointer.origin;
    const done = Math.min(1, share);
    return { x: from.x + (move.to.x - from.x) * done, y: from.y + (move.to.y - from.y) * done };
  } } })) };
  assert.ok(checkTimeline(linear).problems.some((problem) => /starts at/.test(problem)), 'the check finds a hard start');
}

/** The renderer keeps a slow camera move between the pixels; FFmpeg's zoompan does not, and the check says so. */
async function checkDrawing(take, definition, root) {
  const still = { ...definition, film: { ...definition.film, push: 0.03, pointer: false, timing: { tailMs: 1600 } }, steps: [{ action: 'wait', ms: 1000 }] };
  const quiet = { ...take, steps: [{ place: [0], action: 'wait', after: 0 }] };
  const timeline = scheduleTake(quiet, still);
  const file = path.join(root, 'push.mkv');
  const renderer = await openFilmRenderer(SIZE);
  try {
    await renderer.clip(quiet, timeline, still.film, file);
  } finally {
    await renderer.close();
  }
  const checked = await checkClip(file, timeline);
  assert.deepEqual(checked.problems, []);
  assert.ok(checked.numbers.tremble !== null && checked.numbers.tremble < TREMBLE_LIMIT);
  const rounded = path.join(root, 'zoompan.mkv');
  const zoom = `(1+0.03*(0.5-cos(PI*on/${timeline.frames})/2))`;
  execFileSync(ffmpegPath, ['-loglevel', 'error', '-y', '-i', file, '-vf', `select='eq(n,0)',zoompan=z='${zoom}':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2'`
    + `:d=${timeline.frames}:s=${SIZE.width}x${SIZE.height}:fps=60`, '-frames:v', String(timeline.frames), '-c:v', 'libx264', '-crf', '8', rounded]);
  assert.ok(await measureTremble(rounded, timeline) > TREMBLE_LIMIT, 'the check finds a tool that rounds to whole pixels');

  // An App Store preview is 886 points wide, which four does not divide.
  const narrow = await openFilmRenderer({ width: 322, height: 180 });
  const folder = path.join(root, 'narrow');
  const card = path.join(folder, 'narrow.mkv');
  fs.mkdirSync(folder);
  try {
    await narrow.card({ title: 'Orders' }, {}, { durationMs: 200, fps: 60, folder, name: 'narrow' }, card);
  } finally {
    await narrow.close();
  }
  assert.equal(execFileSync(ffprobeStatic.path, ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', card], { encoding: 'utf8' }).trim(), '322,180');
}

/** A tall video keeps its headline and its stage still while the camera moves inside the window. */
async function checkTall(url, root) {
  const size = { width: 360, height: 640 };
  const tall = { motion: 'film', url, viewport: { width: 400, height: 356 }, outputSize: size, stage: { headline: 'Two steps' },
    background: { color: '#204060', borderRadius: 16, padding: 20 }, chrome: { url: 'Orders' }, film: { captureScale: 1.4, backdrop: { glow: null } },
    steps: [{ action: 'click', selector: '#load', zoom: 1.6, narration: 'Load.' }, { action: 'wait', ms: 200 }] };
  const take = await captureTake(tall, path.join(root, 'captures', 'tall'));
  const timeline = scheduleTake(take, tall);
  const { window, inside, bar, headline } = timeline.layout;
  assert.ok(window.y > size.height * 0.17 && window.y + window.height < size.height * 0.75, 'room stays for the headline and the captions');
  assert.deepEqual([bar.url, headline], ['Orders', 'Two steps'], 'the settings of the other recorder count');
  assert.deepEqual(checkTimeline(timeline).problems, []);
  for (const { to } of timeline.views) {
    const seen = (at, start, length, middle) => at + (start - middle) / to.scale >= start - 0.01 && at + (start + length - middle) / to.scale <= start + length + 0.01;
    assert.ok(seen(to.x, inside.x, inside.width, 180) && seen(to.y, inside.y, inside.height, 320), 'the page always fills the window');
  }
  const file = path.join(root, 'tall.mkv');
  const renderer = await openFilmRenderer(size);
  try {
    await renderer.clip(take, timeline, tall.film, file);
  } finally {
    await renderer.close();
  }
  assert.deepEqual((await checkClip(file, timeline)).problems, []);
  assert.ok(!fs.readdirSync(root).some((name) => name.endsWith('.png')), 'the picture of the headline is removed');
  const top = `crop=360:${Math.floor(window.y - 40)}:0:0`;
  const close = Math.round((timeline.views[0].at + timeline.views[0].ms) * 0.06) + 6;
  const bands = [0, close].map((frame) => execFileSync(ffmpegPath, ['-loglevel', 'error', '-i', file, '-vf', `select='eq(n,${frame})',${top},format=gray`, '-frames:v', '1', '-f', 'rawvideo', 'pipe:1']));
  assert.ok(bands[0].some((value) => value > 200), 'the headline is there');
  const change = bands[0].reduce((sum, value, index) => sum + Math.abs(value - bands[1][index]), 0) / bands[0].length;
  assert.ok(change < 0.5, `the headline stays where it is during a zoom (mean change ${change})`);
}

function streams(file) {
  return JSON.parse(execFileSync(ffprobeStatic.path, ['-v', 'error', '-count_packets', '-show_entries', 'stream=codec_type,r_frame_rate,nb_read_packets',
    '-of', 'json', file], { encoding: 'utf8' })).streams;
}

async function checkBuild(definition, root) {
  fs.mkdirSync(path.join(root, 'demo'), { recursive: true });
  fs.writeFileSync(path.join(root, 'demo', 'clip.recording.json'), JSON.stringify(definition));
  const text = definition.steps.filter((step) => step.narration).map((step) => step.narration).join(' ');
  for (const [folder, seconds] of [['draft', 4], ['final', 9]]) {
    fs.mkdirSync(path.join(root, 'voice', folder), { recursive: true });
    execFileSync(ffmpegPath, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=220:duration=${seconds}`, path.join(root, 'voice', folder, 'clip.wav')]);
    fs.writeFileSync(path.join(root, 'voice', folder, 'clip.words.json'), JSON.stringify({ version: 1, words: evenWords(text, seconds) }));
  }
  execFileSync(ffmpegPath, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=1', '-pix_fmt', 'yuv420p', path.join(root, 'intro.mp4')]);
  const table = path.join(root, 'tour.film.json');
  fs.writeFileSync(table, JSON.stringify({ size: SIZE, quality: { crf: 20, preset: 'veryfast' }, voices: 'voice/draft', scenes: [
    { id: 'intro', video: 'intro.mp4', from: 0.2, to: 0.8, ms: 900, minMs: 1000 }, { id: 'title', card: { title: 'Orders', subtitle: 'A short tour' }, ms: 1200, chapter: 'Start' },
    { id: 'clip', recording: 'demo/clip.recording.json', chapter: 'Orders' }] }));
  const lines = [];
  const log = (line) => lines.push(line);
  const draft = await buildVideo(readTable(table), { log });
  const [picture, sound] = streams(draft.output);
  assert.equal(picture.r_frame_rate, '60/1');
  assert.equal(Number(picture.nb_read_packets), draft.frames);
  assert.equal(sound.codec_type, 'audio');
  assert.ok(draft.scenes.every((scene) => !scene.warnings.length), `scenes have warnings: ${draft.scenes.flatMap((scene) => scene.warnings)}`);
  assert.equal(draft.scenes[0].frames, 60, 'a part of a video fills the time it is given');
  assert.equal(draft.scenes[2].start, draft.scenes[1].start + draft.scenes[1].frames - 15, 'neighbours overlap by their transition');
  assert.match(fs.readFileSync(draft.output.replace('.mp4', '.srt'), 'utf8'), /First load the orders\./);
  const finished = () => buildVideo(readTable(table, { voices: [path.join(root, 'voice', 'final'), path.join(root, 'voice', 'draft')], output: path.join(root, 'output', 'final.mp4') }), { log });
  const final = await finished();
  assert.equal(final.scenes[2].recorded, false, 'a new voice needs no new take');
  assert.deepEqual(final.scenes.map((scene) => scene.drawn), [false, false, true], 'only the scene with the new voice is drawn again');
  assert.ok(final.scenes[2].frames >= 9 * 60, 'the clip is as long as its longer voice');
  const filmed = path.join(final.scenes[2].take.directory, 'take.json');
  const kept = JSON.parse(fs.readFileSync(filmed, 'utf8'));
  assert.match(kept.pictures, /^[0-9a-f]{40}$/);
  const drawn = async () => (await finished()).scenes.map((scene) => scene.drawn);
  assert.deepEqual(await drawn(), [false, false, false], 'nothing changed, nothing is drawn');
  fs.writeFileSync(filmed, `${JSON.stringify({ ...kept, pictures: 'of another day' }, null, 1)}\n`);
  assert.deepEqual(await drawn(), [false, false, true], 'other pictures of the same steps are drawn again');
  assert.equal(Number(streams(final.output)[0].nb_read_packets), final.frames);

  // A fault that the motion check found is told in every build, not only in the one that drew the clip.
  const checked = final.scenes[2].file.replace('.mkv', '.check.json');
  assert.ok(!fs.existsSync(checked), 'the check of a replaced drawing is gone with it');
  const now = (await finished()).scenes[2];
  assert.deepEqual(now.problems, []);
  fs.writeFileSync(now.file.replace('.mkv', '.check.json'), JSON.stringify({ problems: ['the picture jumps'], numbers: {} }));
  assert.deepEqual((await finished()).scenes[2].problems, ['the picture jumps']);

  // A draft uses the take of the full size, and drawing one does not throw away the other.
  const half = await buildVideo(readTable(table, { draft: true }), { log });
  assert.equal(half.scenes[2].recorded, false);
  assert.ok(fs.existsSync(now.file) && fs.existsSync(half.scenes[2].file));
}

/** A flight through two lights: steps on their words, an even camera, readable steps, and moving icons. */
async function checkFlightScene(root) {
  const file = path.join(root, 'work.flight.json');
  fs.writeFileSync(file, JSON.stringify(FLIGHT));
  const flight = readFlight(file);
  const voices = new Map(flight.parts.map((part) => { const words = timed(part.narration); return [part.id, { file: 'none.wav', words, durationMs: words.at(-1).end * 1000 + 200 }]; }));
  const opening = { x: 24, y: 14, width: 592, height: 332, radius: 6 };
  const plan = planFlight(flight, voices, { size: SIZE, fps: 60, opening });
  assert.deepEqual(checkFlight(plan), []);
  const spoken = (id, word) => plan.voice.find((voice) => voice.id === id).at + voices.get(id).words.find((item) => item.text.startsWith(word)).start * 1000;
  assert.ok(Math.abs(plan.stops[0].lands[0] - spoken('P2', 'list')) < 1, 'a step lands on its word');
  assert.ok(Math.abs(plan.stops[1].lands[1] - spoken('P3', 'send')) < 1);
  assert.ok(plan.stops[1].lands[2] > spoken('P3', 'send') + 420, 'a step without a word comes after the voice');
  const places = placeLights(plan.lights);
  const held = planFlight(flight, voices, { size: SIZE, fps: 60, opening, holdMs: 250 });
  const start = eyeOf(flightCamera(held, places, 0)).at;
  assert.deepEqual(checkFlight(held), []);
  assert.deepEqual(eyeOf(flightCamera(held, places, 250)).at, start, 'the camera stands while a clip dissolves into the window');
  assert.notDeepEqual(eyeOf(flightCamera(held, places, 700)).at, start);
  plan.stops.forEach((stop) => {
    const eye = eyeOf(flightCamera(plan, places, stop.lands.at(-1)));
    for (const station of [places[stop.light].light, ...places[stop.light].stations]) {
      const at = onPicture(eye, station, SIZE);
      assert.ok(at.x > 30 && at.x < SIZE.width - 30 && at.y > 30 && at.y < SIZE.height - 60, 'the light and its steps are in the picture');
    }
  });
  for (const size of [{ width: 360, height: 640 }, { width: 360, height: 360 }]) {
    for (const stop of plan.stops) {
      const eye = eyeOf(flightCamera(plan, places, stop.lands.at(-1)));
      const seen = [places[stop.light].light, ...places[stop.light].stations].map((station) => onPicture(eye, station, size));
      assert.ok(seen.every(({ x, y }) => x > 15 && x < size.width - 15 && y > 15 && y < size.height - 15), 'tall and square videos show the light and all its steps');
    }
  }
  assert.throws(() => { fs.writeFileSync(file, JSON.stringify({ ...FLIGHT, parts: [{ ...FLIGHT.parts[1], id: '../P2' }] })); readFlight(file); }, /part name/);
  assert.ok(linePieces(plan, places).every((piece) => piece.points.flat().every(Number.isFinite)));
  const ring = placeLights(Array.from({ length: 5 }, () => ({ steps: ['One', 'Two', 'Three'] })));
  const round = { stops: ring.map((_, light) => ({ light, open: 0, lands: [500, 1000, 1500], flight: { at: 0, ms: 1000 } })) };
  for (const { kind, points } of linePieces(round, ring)) {
    assert.ok(kind !== 'way' || ring.every((place) => !crossesNames(place, points)), 'the line leads around the names of the steps');
  }
  const { dive, ...close } = flight.parts.at(-1);
  const meeting = planFlight({ ...flight, parts: [...flight.parts.slice(0, -1), { ...close, meet: dive }] }, voices, { size: SIZE, fps: 60, opening });
  assert.deepEqual(checkFlight(meeting), []);
  assert.equal(meeting.ms, meeting.meet.at + meeting.meet.ms, 'the flight ends when the light in the middle is brightest');
  const { x, y } = onPicture(eyeOf(flightCamera(meeting, places, meeting.ms)), [0, 0, 0], SIZE);
  assert.ok(Math.hypot(x - SIZE.width / 2, y - SIZE.height / 2) < 0.01, 'that light stands in the middle of the picture');
  assert.ok(meetingLines(places).every(({ points }) => points.at(-1).every((value) => value === 0) && points.flat().every(Number.isFinite)));
  for (const [name, icon] of Object.entries(ICONS)) {
    const [first, later] = [icon(0.4), icon(1.3)];
    assert.ok([...first, ...later].every((line) => Number.isFinite(line.light) && line.points.flat().every((value) => Math.abs(value) < 1.45)), `the icon ${name} stays in its box`);
    assert.notDeepEqual(first, later, `the icon ${name} moves`);
  }
  assert.throws(() => planFlight({ ...flight, parts: [{ ...flight.parts[1], steps: ['missing', 'check'] }] }, voices, { size: SIZE, fps: 60 }), /missing/);
  const wind = writeWind({ ...plan, ms: 4000 }, path.join(root, 'wind.wav'));
  assert.ok(Math.abs(mediaMs(wind) - 4000) < 5);

  const renderer = await openFilmRenderer(SIZE);
  try {
    const output = path.join(root, 'flight.mkv');
    const land = plan.stops[0].lands[1];
    await renderer.flight({ ...plan, voice: null, window: null, startMs: land - 200 }, 30, null, output);
    assert.equal(Number(streams(output)[0].nb_read_packets), 30);
    const [before, after] = [0, 29].map((frame) => execFileSync(ffmpegPath, ['-loglevel', 'error', '-ss', String(frame / 60), '-i', output, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1'], { maxBuffer: 1 << 26 }));
    const station = onPicture(eyeOf(flightCamera(plan, places, land + 280)), places[0].stations[1], SIZE);
    const light = (picture) => { let sum = 0; for (let y = -12; y <= 12; y += 1) for (let x = -12; x <= 12; x += 1) sum += picture[(Math.round(station.y) + y) * SIZE.width + Math.round(station.x) + x]; return sum / 625; };
    assert.ok(light(after) > light(before) + 12, `the step lights up on its word: ${light(before).toFixed(0)} to ${light(after).toFixed(0)}`);
    const card = planCard(flight, 'ship', 500, { fps: 60 });
    await renderer.flight(card, 30, null, path.join(root, 'flight-card.mkv'));
    assert.equal(planCard(flight, 'plan', 500, { fps: 60, after: plan, overlapMs: 250 }).startMs, plan.ms - 250, 'the card after a flight goes on from where it ended');
  } finally {
    await renderer.close();
  }
}

/** Captions by sentence: no leftovers, no end of a sentence before the start of the next. */
function checkSentences() {
  const cues = (text, options) => sentenceCaptions(timed(text), options).map((cue) => cue.text.replace('\n', ' '));
  assert.deepEqual(cues('Then I look for the order. The newest one, from the right shop, with an address that has already been checked twice.'),
    ['Then I look for the order.', 'The newest one, from the right shop,', 'with an address that has already been checked twice.']);
  assert.deepEqual(cues('Every order has a page. It shows what was bought, and how much of it can still go out today. When it runs low, I say so.'),
    ['Every order has a page.', 'It shows what was bought, and how much of it can still go out today.', 'When it runs low, I say so.']);
  assert.deepEqual(cues('When two orders look alike, I do not guess. I ask.'), ['When two orders look alike, I do not guess. I ask.']);
  assert.deepEqual(cues('Open it, and all of it is there. The date. The name. The price.'), ['Open it, and all of it is there.', 'The date. The name. The price.']);
}

/** Run every film test in a folder of its own. */
export async function testFilm() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'demo video film test 5%d-'));
  const server = http.createServer((request, response) => { response.writeHead(200, { 'Content-Type': 'text/html' }); response.end({ '/long': LONG_PAGE, '/frame': FRAME_PAGE, '/deep': DEEP_PAGE }[request.url] ?? PAGE); });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  try {
    checkMovement();
    checkWords();
    checkShared(root);
    checkPauses(root);
    checkSentences();
    checkTable(root);
    checkPlans();
    await checkSounds(root);
    const definition = definitionFor(`http://127.0.0.1:${server.address().port}`);
    const take = await checkTake(definition, root);
    await checkFolders(take, definition, root);
    checkSchedule(take, definition);
    await checkDeep(`${definition.url}/deep`, root);
    await checkWindow(`${definition.url}/long`, root);
    await checkPrepared(`${definition.url}/frame`, root);
    await checkDrawing(take, definition, root);
    await checkTall(definition.url, root);
    await checkFlightScene(root);
    await checkBuild(definition, root);
    console.log('[film-test] passed.');
  } finally {
    server.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await testFilm();
