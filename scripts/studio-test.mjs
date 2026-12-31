// Tests setup planning, user defaults, the voice list, the cloning steps, CC-Gen-Ultimate's voices, and the installer. Everything happens in a
// temporary home folder with stand-in npm packages, so nothing reaches the network or the user's own files.
// Run it from the skill folder: node scripts/studio-test.mjs

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scripts = path.dirname(fileURLToPath(import.meta.url));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-studio-test-'));
const home = path.join(root, 'home');
const runtime = path.join(home, '.demo_video');
fs.mkdirSync(home);
Object.assign(process.env, { HOME: home, USERPROFILE: home, CODEX_HOME: path.join(home, '.codex'), DEMO_VIDEO_NO_UPDATE_CHECK: '1',
  DEMO_VIDEO_CCGEN: '' }); // The tests never open this computer's own CC-Gen-Ultimate.
delete process.env.DEMO_BASE_URL;

// Loaded after the home folder is set, because some paths are read on import.
const { takeBaseUrl } = await import('./lib/base-url.mjs');
const { CLONE_MODELS } = await import('./lib/clone-env.mjs');
const { downloadVerified } = await import('./lib/download.mjs');
const { prepareNarration } = await import('./lib/narration-text.mjs');
const { chromiumInstalled, dependenciesInstalled, runtimeScriptsDir, syncScripts, updateRuntimeManifest } = await import('./lib/npm-env.mjs');
const { explainFailure, planSetup, testDefinition } = await import('./lib/setup.mjs');
const { describeUserConfig, narrationFingerprint, readUserConfig, resetUserConfig, setUserConfig, userConfigFile, withUserDefaults,
} = await import('./lib/user-config.mjs');
const { narrationLanguage } = await import('./lib/voice-language.mjs');
const { listVoices, resolveVoice, sampleLine } = await import('./lib/voices.mjs');

/** Run a script and return its exit code and output. */
function run(script, ...args) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', cwd: root, timeout: 120_000 });
  return { status, stdout, stderr };
}

const studio = (...args) => run(path.join(scripts, 'studio.mjs'), ...args);

/** Run a studio command with --json and return its result; stdout must hold nothing else. */
function studioJson(...args) {
  const { status, stdout, stderr } = studio(...args, '--json');
  assert.equal(status, 0, stderr || stdout);
  return JSON.parse(stdout);
}

function studioFails(pattern, ...args) {
  const { status, stderr } = studio(...args);
  assert.equal(status, 1, `studio.mjs ${args.join(' ')} should fail`);
  assert.match(stderr, pattern);
  assert.doesNotMatch(stderr, /\n\s+at /, 'no stack trace');
}

function testHelpAndErrors() {
  for (const args of [[], ['--help'], ['setup', '--help'], ['status', '--help'], ['config', '--help'], ['voices', '--help'],
    ['voices', 'preview', '--help'], ['clone', '--help']]) {
    const { status, stdout } = studio(...args);
    assert.equal(status, 0);
    assert.match(stdout, /^Usage: node studio\.mjs/);
  }
  for (const script of ['bootstrap', 'doctor', 'install-skill', 'update-skill']) {
    const { status, stdout } = run(path.join(scripts, `${script}.mjs`), '--help');
    assert.equal(status, 0);
    assert.match(stdout, /^Usage: /);
  }
  assert.ok(!fs.existsSync(runtime), '--help changes nothing');
  studioFails(/not a command/, 'constructor');
  studioFails(/Unknown option '--languages'/, 'voices', '--languages', 'es');
  studioFails(/--check-model must be one of/, 'setup', '--plan', '--check-model', 'huge');
  const failed = studio('config', 'get', 'nothing', '--json');
  assert.equal(failed.status, 1);
  assert.match(JSON.parse(failed.stdout).error, /not a setting/);
}

function testBeforeSetup() {
  const state = studio('status', '--json');
  assert.equal(state.status, 1, 'FFmpeg is missing');
  const { ready, next } = JSON.parse(state.stdout);
  assert.equal(ready, false);
  assert.match(next, /studio\.mjs" setup$/);
  const full = planSetup();
  const basic = planSetup({ checkNarration: false });
  assert.ok(full.items.every((item) => !item.installed && item.sizeMb > 0));
  assert.ok(basic.neededMb > 1500 && full.neededMb > basic.neededMb + 1500);
  assert.equal(studioJson('setup', '--plan').neededMb, full.neededMb);
  studioFails(/not set up yet/, 'voices', 'preview', 'af_heart');
  studioFails(/not set up yet/, 'clone', 'my-voice');
  assert.ok(!fs.existsSync(runtime), 'looking changes nothing');
}

function testFailureMessages() {
  assert.match(explainFailure('npm error code ENOTFOUND'), /could not reach the internet/);
  assert.match(explainFailure('OSError: [Errno 28] No space left on device'), /disk is full/);
  assert.match(explainFailure('Host system is missing dependencies to run browsers.'), /install-deps/);
  assert.equal(explainFailure('file:///x.mjs:3\n\nError: The voice is missing.\n    at main (x.mjs:3:9)\n\nNode.js v22'), 'The voice is missing.');
  assert.equal(explainFailure(''), 'The step stopped without a message.');
}

/** A new package range reaches an existing package.json, and everything else in the file stays. */
function testRuntimeManifest() {
  const file = path.join(root, 'runtime', 'package.json');
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify({ name: 'mine', scripts: { x: 'y' }, dependencies: { own: '1', playwright: '^1.0.0' } }));
  assert.equal(updateRuntimeManifest(file, { playwright: '^2.0.0', testreel: '^1.0.0' }), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')),
    { name: 'mine', scripts: { x: 'y' }, dependencies: { own: '1', playwright: '^2.0.0', testreel: '^1.0.0' } });
  assert.equal(updateRuntimeManifest(file, { playwright: '^2.0.0' }), false);
  fs.writeFileSync(file, '{');
  assert.throws(() => updateRuntimeManifest(file), /not valid JSON/);
}

function testBaseUrl() {
  const argv = ['node', 'x.mjs', '--base-url', 'http://localhost:3000', 'demo.json'];
  takeBaseUrl(argv);
  assert.deepEqual(argv, ['node', 'x.mjs', 'demo.json']);
  assert.equal(process.env.DEMO_BASE_URL, 'http://localhost:3000');
  delete process.env.DEMO_BASE_URL;
  const wrong = run(path.join(scripts, 'compile-video.mjs'), 'demo.json', '--base-url', 'localhost');
  assert.notEqual(wrong.status, 0);
}

function testConfig() {
  assert.deepEqual(readUserConfig(), {});
  assert.ok(describeUserConfig().every((setting) => !setting.changed));
  studioJson('config', 'set', 'voice', 'af_heart');
  assert.deepEqual(studioJson('config', 'set', 'speed=0.95', 'strictNarration=true').saved,
    { engine: 'kokoro', kokoroVoice: 'af_heart', speed: 0.95, strictNarration: true });
  assert.equal(studioJson('config', 'get', 'voice').value, 'af_heart');
  assert.equal(studioJson('config', 'get', 'speed').value, 0.95);
  assert.match(studio('config').stdout, /Voice: af_heart/);
  studioFails(/speed must be a number from 0\.5 to 2/, 'config', 'set', 'speed', 'fast');
  studioFails(/must be true or false/, 'config', 'set', 'audioMastering', 'yes');
  studioFails(/No voice is named/, 'config', 'set', 'voice', 'nobody');
  studioFails(/setting and its value/, 'config', 'set', 'speed');
  studioFails(/fallbackEngine must differ/, 'config', 'set', 'fallbackEngine', 'kokoro');
  studioFails(/does not exist/, 'config', 'set', 'engine=clone', 'cloneVoice=nobody');
  assert.equal(readUserConfig().speed, 0.95, 'a refused change saves nothing');
  assert.deepEqual(studioJson('config', 'reset', 'speed').saved, { engine: 'kokoro', kokoroVoice: 'af_heart', strictNarration: true });
  assert.deepEqual(studioJson('config', 'reset', 'voice').saved, { strictNarration: true });
  fs.writeFileSync(userConfigFile(), '{ "speed": 9 }');
  studioFails(/Your saved defaults have a problem: speed must be/, 'config');
  fs.writeFileSync(userConfigFile(), 'speed');
  studioFails(/not valid JSON/, 'config');
  studioJson('config', 'reset');
  assert.ok(!fs.existsSync(userConfigFile()));
}

/** The video's own setting wins, then the user's default, then the built-in one. */
function testDefaultsOrder() {
  const user = { engine: 'piper', piperVoice: 'en_US-ryan-high', speed: 1.2, fallbackEngine: 'kokoro' };
  assert.deepEqual(withUserDefaults({}, user), user);
  assert.deepEqual(withUserDefaults({ speed: 1 }, user), { ...user, speed: 1 });
  // A video that names a Kokoro voice must not be spoken by Piper.
  assert.equal(withUserDefaults({ kokoroVoice: 'am_adam' }, user).engine, undefined);
  assert.equal(withUserDefaults({ kokoroVoice: 'am_adam' }, user).fallbackEngine, undefined, 'no fallback to the same engine');
  assert.equal(withUserDefaults({ fallbackEngine: 'piper' }, user).fallbackEngine, null, 'a fallback that is the default engine is dropped');
  assert.equal(withUserDefaults({ engine: 'piper', fallbackEngine: 'piper' }, user).fallbackEngine, 'piper', 'a definition that names both keeps its mistake, which is reported');
  assert.equal(withUserDefaults({ voiceCandidates: [{ id: 'a' }, { id: 'b' }] }, user).engine, undefined);
  assert.equal(withUserDefaults({ kokoroLang: 'en-gb' }, { kokoroVoice: 'ff_siwis' }).kokoroVoice, undefined);
  assert.equal(withUserDefaults({ engine: 'clone', cloneVoice: 'b' }, { cloneModel: 'xtts' }).cloneModel, undefined);

  const definition = path.join(root, 'demo.recording.json');
  fs.writeFileSync(definition, JSON.stringify({ narrationConfig: { speed: 1 }, steps: [] }));
  const plain = crypto.createHash('sha256').update(fs.readFileSync(definition)).digest('hex');
  assert.equal(narrationFingerprint(definition, {}), plain, 'narration made before 1.8.0 stays valid');
  assert.equal(narrationFingerprint(definition, { speed: 1.5 }), plain, 'an overridden default does not count');
  assert.notEqual(narrationFingerprint(definition, { kokoroVoice: 'af_heart' }), plain, 'a default in use does');
}

/** The shipped templates leave every value a user can set to the user, except the ones their format needs. */
function testTemplates() {
  const skill = path.dirname(scripts);
  const templates = fs.readdirSync(skill).filter((name) => /^template\..*json$/.test(name));
  assert.equal(templates.length, 4, 'run this test from the skill folder, which holds the templates');
  for (const name of templates) {
    const { narrationConfig } = JSON.parse(fs.readFileSync(path.join(skill, name), 'utf8'));
    const repeated = describeUserConfig({}).filter((setting) => narrationConfig[setting.key] === setting.default);
    assert.deepEqual(repeated.map((setting) => setting.key), [], `${name} repeats built-in values`);
    assert.equal(withUserDefaults(narrationConfig, { engine: 'kokoro', kokoroVoice: 'af_heart' }).kokoroVoice, 'af_heart');
  }
}

async function testVoices() {
  const voice = (key, name) => ({ key, language: { code: key.split('-')[0], name_english: name }, files: { a: { size_bytes: 60e6 } } });
  const catalog = Object.fromEntries([voice('es_ES-davefx-medium', 'Spanish'), voice('en_US-ryan-medium', 'English'),
    voice('../escape', 'None')].map((entry) => [entry.key, entry]));
  let requests = 0;
  const server = http.createServer((request, response) => {
    requests += 1;
    response.end(JSON.stringify(catalog));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const catalogUrl = `http://127.0.0.1:${server.address().port}`;
  const offline = await listVoices({ provider: 'piper', catalogUrl: 'http://127.0.0.1:1' });
  assert.deepEqual(offline.voices, []);
  assert.match(offline.notes[0], /could not be read/);
  const all = await listVoices({ catalogUrl });
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  const count = (provider) => all.voices.filter((entry) => entry.provider === provider).length;
  assert.deepEqual([count('kokoro'), count('piper'), count('tiny-tts'), count('clone')], [54, 2, 2, 0]);
  assert.ok(!all.voices.some((entry) => entry.id.includes('..')), 'a name that is not a voice name is dropped');

  // The catalog is saved now, so the command line needs no network.
  const spanish = studioJson('voices', '--language', 'spanish').voices;
  assert.deepEqual(spanish.map((entry) => entry.id), ['ef_dora', 'em_alex', 'em_santa', 'es_ES-davefx-medium']);
  assert.equal(requests, 1);
  assert.deepEqual(studioJson('voices', '--downloaded').voices, []);
  assert.match(studioJson('voices', '--cloned').notes[0], /No cloned voices yet/);
  assert.match(studio('voices', '--provider', 'kokoro').stdout, /English \(en-GB\): bf_alice/);
  studioFails(/--provider must be one of/, 'voices', '--provider', 'other');

  assert.deepEqual(resolveVoice('es_ES-davefx-medium').config, { engine: 'piper', piperVoice: 'es_ES-davefx-medium' });
  assert.throws(() => resolveVoice('af_heart', 'piper'), /No Piper voice is named/);
  assert.equal(narrationLanguage({}), 'en');
  assert.equal(narrationLanguage({ kokoroVoice: 'zf_xiaobei' }), 'zh');
  assert.equal(narrationLanguage({ engine: 'piper', piperVoice: 'es_ES-davefx-medium' }), 'es');
  for (const { language } of all.voices) assert.ok(sampleLine(language), `sample line for ${language}`);
}

/** Stand-ins for the npm packages, enough for the commands that run from the runtime's copy of the scripts. */
function installStubPackages() {
  const packages = { testreel: '', playwright: '', 'ffmpeg-static': "module.exports = 'ffmpeg';",
    'ffprobe-static': "module.exports = { path: 'ffprobe' };",
    'tiny-tts': "module.exports = class { async speak(text, { output }) { require('fs').writeFileSync(output, text); } async dispose() {} };" };
  for (const [name, source] of Object.entries(packages)) {
    const folder = path.join(runtime, 'node_modules', name);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ name, version: '1.0.0', main: 'index.js' }));
    fs.writeFileSync(path.join(folder, 'index.js'), source);
  }
  // The package without the program its install script downloads is not a finished install.
  assert.equal(dependenciesInstalled(runtime), false);
  fs.writeFileSync(path.join(runtime, 'node_modules', 'ffmpeg-static', 'ffmpeg'), '');
  assert.equal(dependenciesInstalled(runtime), true);
  const unfinished = path.join(runtime, '.npm-install-unfinished');
  fs.writeFileSync(unfinished, '');
  assert.equal(dependenciesInstalled(runtime), false, 'an install that was stopped is done again');
  fs.rmSync(unfinished);
}

/** A browser counts as installed when every part that the installed Playwright drives has finished downloading. */
function testBrowserParts() {
  const own = path.join(root, 'browser-home');
  const browsers = path.join(own, 'browsers');
  fs.mkdirSync(path.join(own, 'node_modules', 'playwright-core'), { recursive: true });
  fs.writeFileSync(path.join(own, 'node_modules', 'playwright-core', 'browsers.json'), JSON.stringify({ browsers: [
    { name: 'chromium', revision: '12' }, { name: 'chromium-headless-shell', revision: '12' }, { name: 'ffmpeg', revision: '3', revisionOverrides: { mac12: '4' } },
    { name: 'webkit', revision: '9' }] }));
  const finish = (name) => {
    fs.mkdirSync(path.join(browsers, name), { recursive: true });
    fs.writeFileSync(path.join(browsers, name, 'INSTALLATION_COMPLETE'), '');
  };
  finish('chromium-12');
  fs.mkdirSync(path.join(browsers, 'chromium_headless_shell-12'));
  finish('ffmpeg-4');
  assert.equal(chromiumInstalled(browsers, own), false, 'a stopped download is not a browser');
  finish('chromium_headless_shell-12');
  assert.equal(chromiumInstalled(browsers, own), true);
}

/** Built-in abbreviations are English: in another language the same letters in lower case are a word. */
function testAbbreviations() {
  const english = prepareNarration('Open the api of Json.', {}).spokenText;
  const italian = prepareNarration('Vai ai dati, poi apri JSON.', { engine: 'kokoro', kokoroVoice: 'if_sara' }).spokenText;
  assert.ok(!english.includes('Json') && italian.startsWith('Vai ai dati,') && !italian.includes('JSON'), `${english} | ${italian}`);
  assert.ok(prepareNarration('Apri nuvora.', { engine: 'kokoro', kokoroVoice: 'if_sara', pronunciations: { Nuvora: 'Nu Vora' } }).spokenText.includes('Nu Vora'),
    'a word the user added counts in any case');
}

/** What stopped downloads leave behind goes away with the next one; a file another run still writes stays. */
async function testLeftoverDownloads() {
  const target = path.join(root, 'downloads', 'model.onnx');
  fs.mkdirSync(path.dirname(target));
  const [old, fresh] = [`${target}.1.aa.partial`, `${target}.2.bb.partial`];
  for (const file of [old, fresh]) fs.writeFileSync(file, 'half');
  const hours = (Date.now() - 3 * 60 * 60 * 1000) / 1000;
  fs.utimesSync(old, hours, hours);
  await assert.rejects(downloadVerified('http://127.0.0.1:1/model.onnx', target, { sha256: '0', idleMs: 2000, label: 'the model' }));
  assert.deepEqual([fs.existsSync(old), fs.existsSync(fresh)], [false, true]);
}

function testPreview() {
  const preview = studioJson('voices', 'preview', 'FEMALE', '--no-play');
  assert.equal(preview.played, false);
  assert.equal(fs.readFileSync(preview.file, 'utf8'), sampleLine('en'));
  const output = path.join(root, 'own.wav');
  assert.equal(studioJson('voices', 'preview', 'MALE', '--no-play', '--text', 'Hi there.', '--output', output).file, output);
  assert.equal(fs.readFileSync(output, 'utf8'), 'Hi there.');
}

/** Through a linked home folder, the runtime's scripts must still know they are the runtime's, or they start themselves again. */
function testLinkedHome() {
  const linked = path.join(root, 'linked-home');
  fs.symlinkSync(home, linked, 'junction');
  const resolved = fs.realpathSync.native(runtimeScriptsDir());
  Object.assign(process.env, { HOME: linked, USERPROFILE: linked });
  try {
    assert.notEqual(runtimeScriptsDir(), resolved);
    assert.equal(syncScripts(resolved), 'isolated');
  } finally {
    Object.assign(process.env, { HOME: home, USERPROFILE: home });
  }
}

function testCloneSteps() {
  const profile = path.join(runtime, 'voices', 'my-voice');
  const clip = path.join(root, 'clip.wav');
  fs.writeFileSync(clip, 'RIFF');
  const clone = (...args) => studioJson('clone', 'my-voice', ...args);
  assert.equal(clone().step, 1);
  assert.ok(!fs.existsSync(profile), 'asking for the step creates nothing');
  studioFails(/Start with whose voice it is/, 'clone', 'my-voice', '--reference', clip);
  studioFails(/Voice profile names/, 'clone', '../outside');
  studioFails(/One step at a time/, 'clone', 'my-voice', '--reference', clip, '--consent', clip);

  const sample = clone('--speaker', 'Test Person');
  assert.equal(sample.step, 2);
  assert.ok(sample.read.length > 200, 'the passage to read');
  studioFails(/Recording not found/, 'clone', 'my-voice', '--reference', path.join(root, 'missing.wav'));
  const consent = clone('--reference', clip);
  assert.equal(consent.step, 3);
  assert.match(consent.read, /Test Person/);
  studioFails(/Record the consent first/, 'clone', 'my-voice', '--create');
  const create = clone('--consent', clip, '--model', 'qwen3-tts');
  assert.equal(create.step, 4);
  assert.ok(create.downloadMb > 5000);
  assert.match(create.next, /--create --yes --model qwen3-tts$/);
  // The download is refused until the user agrees, before anything is installed or checked.
  studioFails(/needs about [\d.]+ GB of downloads .*--yes/, 'clone', 'my-voice', '--create', '--model', 'qwen3-tts');
  assert.ok(!fs.existsSync(path.join(profile, 'profile.json')));

  // A new consent sentence has a new code, so the earlier consent recording no longer counts.
  const again = clone('--speaker', 'Test Person');
  assert.equal(again.step, 3);
  assert.notEqual(again.read, consent.read);

  // A finished profile, as voice-profile.mjs create leaves it.
  fs.rmSync(path.join(profile, 'consent-pending.json'));
  fs.writeFileSync(path.join(profile, 'profile.json'), JSON.stringify({ speaker: 'Test Person', created: '2026-12-01T00:00:00Z',
    model: 'qwen3-tts', rights: 'own', consent: { verified: true }, reference: { sha256: 'x', transcript: 'Wrong words.' } }));
  assert.equal(clone().done, true);
  assert.equal(clone('--transcript', 'Right words.').transcript, 'Right words.');
  assert.deepEqual(studioJson('voices', '--cloned').voices.map((voice) => [voice.id, voice.speaker]), [['my-voice', 'Test Person']]);
  assert.deepEqual(studioJson('config', 'set', 'voice', 'my-voice').saved,
    { engine: 'clone', cloneVoice: 'my-voice', cloneModel: 'qwen3-tts' });
  studioFails(/--yes/, 'voices', 'preview', 'my-voice', '--no-play');
  const removed = run(path.join(runtime, 'scripts', 'voice-profile.mjs'), 'delete', 'my-voice');
  assert.match(JSON.parse(removed.stdout).defaults, /default cloned voice/);
  resetUserConfig();
  assert.throws(() => setUserConfig({ engine: 'clone' }), /needs a cloned voice/);
  assert.ok(CLONE_MODELS['qwen3-tts'].commercial);
}

/** Stands in for `ccgen`: the same two commands and events. A clip holds its text and the options it was spoken with. */
const FAKE_CCGEN = `
const fs = require('fs');
const [command, ...args] = process.argv.slice(2);
const option = (name) => args[args.indexOf(name) + 1];
const emit = (event) => console.log(JSON.stringify(event));
if (command === 'voices') {
  const own = (name, more) => ({ key: 'library:' + name.length, name, language: 'ur', seconds: 9, text: 'x', ...more });
  emit({ saved: [own('Amina', { consent: true, fingerprint: process.env.FAKE_FINGERPRINT ?? 'one' }), own('Stranger', {})],
    stock: [{ key: 'kokoro:af_heart', name: 'Heart', language: 'en', use: 'any' }, { key: 'piper:es_ES-x-medium', name: 'X', language: 'es', use: 'personal' }] });
} else if (option('--voices') === 'xtts') {
  emit({ event: 'done', ok: false, exit_code: 2, message: 'Accept the licence first.' });
  process.exitCode = 2;
} else {
  fs.appendFileSync(process.env.FAKE_STARTS, 'start\\n');
  console.log('{a library says hello');
  require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const { text, out } = JSON.parse(line);
    if (text.includes('crash')) process.exit(3);
    if (text.includes('refuse')) return emit({ event: 'error', input: out, message: 'This line is no good.' });
    fs.writeFileSync(option('--output-dir') + '/' + out, [text, option('--voice'), option('--to'), option('--voices')].join('|'));
    emit({ event: 'speech', input: out, unclear: text.includes('mumble') });
    emit({ event: 'file', input: out });
  });
}`;

async function testCcgenVoices() {
  const program = path.join(root, 'fake-ccgen.cjs');
  const starts = path.join(root, 'starts.txt');
  fs.writeFileSync(program, FAKE_CCGEN);
  studioFails(/No voice is named "Amina"/, 'config', 'set', 'voice', 'Amina');
  assert.deepEqual(studioJson('voices', '--provider', 'ccgen').voices, [], 'without the app there is nothing to list');
  Object.assign(process.env, { DEMO_VIDEO_CCGEN: JSON.stringify([process.execPath, program]), FAKE_STARTS: starts });
  const synthesizer = await import('./lib/synthesize.mjs');
  const warnings = [];
  const { warn } = console;
  try {
    const ids = (...args) => studioJson('voices', ...args).voices.filter((voice) => voice.provider === 'ccgen').map((voice) => voice.id);
    assert.deepEqual(ids('--downloaded'), ['Amina'], 'a voice without consent is not offered');
    assert.deepEqual(ids('--provider', 'ccgen'), ['Amina', 'kokoro:af_heart', 'piper:es_ES-x-medium']);
    assert.deepEqual(studioJson('config', 'set', 'voice', 'amina').saved, { engine: 'ccgen', ccgenVoice: 'Amina' });
    studioFails(/no consent recording/, 'config', 'set', 'voice', 'Stranger');
    studioFails(/ccgenModel must be one of/, 'config', 'set', 'ccgenModel', 'other');
    assert.deepEqual(studioJson('config', 'reset', 'voice').saved, {});
    assert.throws(() => setUserConfig({ engine: 'ccgen' }), /needs a voice of CC-Gen-Ultimate/);
    assert.equal(withUserDefaults({ engine: 'ccgen', ccgenVoice: 'Amina' }, { ccgenLanguage: 'es' }).ccgenLanguage, undefined);
    assert.equal(narrationLanguage({ engine: 'ccgen', ccgenVoice: 'Amina' }), 'ur');
    const preview = studioJson('voices', 'preview', 'kokoro:af_heart', '--no-play', '--text', 'Hi there.');
    assert.equal(fs.readFileSync(preview.file, 'utf8'), 'Hi there.|kokoro:af_heart|en|zonos');
    assert.equal(path.basename(preview.file), 'ccgen-kokoro-af_heart.wav');

    console.warn = (line) => warnings.push(line);
    fs.rmSync(starts, { force: true });
    const amina = { engine: 'ccgen', ccgenVoice: 'Amina' };
    const file = path.join(root, 'line.wav');
    const speak = async (text, config = amina) => (await synthesizer.synthesize(text, file, config)) && fs.readFileSync(file, 'utf8');
    assert.equal(await speak('One.'), 'One.|library:5|ur|zonos');
    assert.equal(await speak('سلام'), 'سلام|library:5|ur|zonos');
    await assert.rejects(speak('refuse this'), (error) => error.cause.message === 'This line is no good.');
    assert.equal(await speak('mumble'), 'mumble|library:5|ur|zonos');
    assert.equal(fs.readFileSync(starts, 'utf8'), 'start\n', 'one program speaks the whole narration');
    assert.match(warnings.at(-1), /hard to understand/);
    assert.equal(await speak('Hola.', { engine: 'ccgen', ccgenVoice: 'piper:es_ES-x-medium' }), 'Hola.|piper:es_ES-x-medium|es|zonos');
    assert.match(warnings.at(-1), /personal use only/);
    await assert.rejects(speak('Hi.', { ...amina, ccgenModel: 'xtts' }), (error) => error.cause.message === 'Accept the licence first.');
    assert.match(warnings.at(-1), /non-commercial/);
    await assert.rejects(speak('crash'), (error) => /ended with code 3/.test(error.cause.message));
    assert.equal(await speak('Again.'), 'Again.|library:5|ur|zonos', 'a new program starts after a crash');
    await assert.rejects(speak('Hi.', { ...amina, ccgenVoice: 'Stranger' }), (error) => /no consent recording/.test(error.cause.message));
    await assert.rejects(speak('Hi.', { engine: 'ccgen' }), /needs narrationConfig\.ccgenVoice/);
    await assert.rejects(speak('Hi.', { fallbackEngine: 'piper', engine: 'piper' }), /fallbackEngine/);
  } finally {
    await synthesizer.disposeSynthesizer();
    console.warn = warn;
    process.env.DEMO_VIDEO_CCGEN = '';
  }
}

/** The installer finds the agents on this computer, keeps existing copies, and finishes the others. */
function testInstaller() {
  const skill = path.join(root, 'skill');
  fs.mkdirSync(skill);
  fs.cpSync(scripts, path.join(skill, 'scripts'), { recursive: true });
  for (const name of ['SKILL.md', 'VERSION']) fs.writeFileSync(path.join(skill, name), '0.0.1\n');
  const install = (...args) => run(path.join(skill, 'scripts', 'install-skill.mjs'), ...args);
  const copy = (host) => path.join(home, host, 'skills', 'demo-video-studio');
  assert.match(install().stderr, /No supported agent was found/);
  assert.match(install('--hosts', 'x').stderr, /Unknown option/);
  assert.match(install('--host', 'constructor').stderr, /Unknown host/);
  fs.mkdirSync(path.join(home, '.claude'));
  fs.mkdirSync(path.join(copy('.cursor')), { recursive: true });
  const first = install();
  assert.equal(first.status, 0);
  assert.match(first.stderr, /kept the copy at .*--force/);
  assert.ok(fs.existsSync(path.join(copy('.claude'), 'SKILL.md')), 'an existing copy does not stop the others');
  assert.ok(!fs.existsSync(path.join(copy('.cursor'), 'SKILL.md')));
  assert.ok(!fs.existsSync(path.join(home, '.codex')) && !fs.existsSync(path.join(home, '.agents')), 'no folder for an absent agent');
  assert.equal(install().status, 1, 'nothing installed');
  assert.equal(install('--force', '--host', 'cursor').status, 0);
  assert.equal(fs.readdirSync(path.join(runtime, 'backups', 'cursor')).length, 1);
}

try {
  testHelpAndErrors();
  testBeforeSetup();
  testFailureMessages();
  testRuntimeManifest();
  testBaseUrl();
  testConfig();
  testDefaultsOrder();
  testTemplates();
  await testVoices();
  testAbbreviations();
  await testLeftoverDownloads();
  testBrowserParts();
  installStubPackages();
  testPreview();
  testLinkedHome();
  testCloneSteps();
  await testCcgenVoices();
  testInstaller();
  const definition = testDefinition('http://127.0.0.1:1');
  assert.equal(definition.narrationConfig.engine, 'kokoro', 'the setup video does not depend on user defaults');
  console.log('studio test passed: help, setup plan, defaults, voices, previews, cloning steps, CC-Gen-Ultimate voices, installer');
} finally {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
