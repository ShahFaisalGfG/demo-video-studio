// The work behind `studio.mjs setup`: check this computer, list what setup downloads, install it, and prove the
// result with a short video that records a local page, narrates it, renders it, and is then checked.
//
// Every step runs an existing pipeline script as a child process. Its output goes to ~/.demo_video/setup.log, so the
// user sees one line per step and, when a step fails, the reason in plain words.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execSync, spawn } from 'node:child_process';
import { ALIGN_MODEL_DIR, alignEnvReady } from './align-venv.mjs';
import { DEFAULT_KOKORO_PRECISION, DEFAULT_KOKORO_VOICE, KOKORO_SPEC, kokoroVenvDir } from './kokoro-env.mjs';
import { MIN_NODE_MAJOR, chromiumInstalled, demoVideoHome, dependenciesInstalled, runtimeScriptsDir } from './npm-env.mjs';
import { MAX_VOICE_PYTHON_MINOR, findPython, pythonAdvice, venvReady } from './python-venv.mjs';
import { kokoroDownloadMb } from './voices.mjs';

export const CHECK_MODEL = 'large-v3-turbo';
// Megabytes on disk, measured on Windows in December 2026; Linux and macOS differ a little.
export const SIZES = { packages: 770, chromium: 740, kokoroEnvironment: 145, checkEnvironment: 285,
  checkModels: { 'large-v3-turbo': 1620, 'tiny.en': 78 } };
// Room for the test video and for archives while they unpack.
const SPARE_MB = 1000;
const TEST_NAME = 'setup-test';
const TEST_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Demo Video Studio</title><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f3f5fb;color:#172038;font:20px system-ui,sans-serif}
main{width:680px;padding:44px 52px;border:1px solid #d9deec;border-radius:18px;background:#fff}
h1{margin:0 0 12px;font-size:36px}p{margin:0 0 28px;color:#4d5875}
li{margin:10px 0}button{margin-top:18px;padding:14px 26px;border:0;border-radius:10px;background:#2f5bea;color:#fff;font:600 20px system-ui,sans-serif}
#status{margin:22px 0 0;font-weight:600;color:#157347}</style></head><body><main><h1>Demo Video Studio</h1>
<p>This page is recorded to check the setup.</p><ul><li>Screen recording</li><li>Narration</li><li>Final video</li></ul>
<button id="finish" onclick="document.getElementById('status').textContent='Your studio is ready.'">Finish setup</button>
<p id="status">Waiting</p></main></body></html>`;

/** Whether faster-whisper already has a speech model. */
export function checkModelPresent(model) {
  const hub = path.join(ALIGN_MODEL_DIR, 'hub');
  // The model itself is the last and largest file, so a stopped download still counts as missing.
  return fs.existsSync(hub) && fs.readdirSync(hub).some((entry) => {
    const snapshots = path.join(hub, entry, 'snapshots');
    return entry.startsWith('models--') && entry.endsWith(`-${model}`) && fs.existsSync(snapshots)
      && fs.readdirSync(snapshots).some((revision) => fs.existsSync(path.join(snapshots, revision, 'model.bin')));
  });
}

function commandVersion(command) {
  try {
    return execSync(`${command} --version`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000 }).trim();
  } catch {
    return null;
  }
}

/** Free megabytes on the drive that holds the runtime, or null when the system does not say. */
function freeMb() {
  let folder = demoVideoHome();
  while (!fs.existsSync(folder)) folder = path.dirname(folder);
  try {
    const disk = fs.statfsSync(folder);
    return Math.round(disk.bavail * disk.bsize / 1e6);
  } catch {
    return null;
  }
}

export function gigabytes(megabytes) {
  return megabytes >= 1000 ? `${(megabytes / 1000).toFixed(1)} GB` : `${megabytes} MB`;
}

/**
 * What this computer has and what setup would add: { checks, items, neededMb, problems }. Nothing is installed.
 * `checkNarration` false leaves out speech recognition; `checkModel` is the model it uses.
 */
export function planSetup({ checkNarration = true, checkModel = CHECK_MODEL } = {}) {
  const items = [
    { name: 'Recorder, encoder, and TinyTTS (npm packages)', sizeMb: SIZES.packages, installed: dependenciesInstalled() },
    { name: 'Chromium, a separate copy for recording', sizeMb: SIZES.chromium, installed: chromiumInstalled() },
    { name: 'Kokoro narration (Python packages)', sizeMb: SIZES.kokoroEnvironment,
      installed: venvReady(kokoroVenvDir(), KOKORO_SPEC.imports, KOKORO_SPEC.check) },
    { name: 'Kokoro model with 54 voices', sizeMb: kokoroDownloadMb() || 354, installed: kokoroDownloadMb() === 0 },
    ...(checkNarration ? [
      { name: 'Narration checking (Python packages)', sizeMb: SIZES.checkEnvironment, installed: alignEnvReady() },
      { name: `Speech model for narration checking (${checkModel})`, sizeMb: SIZES.checkModels[checkModel] ?? SIZES.checkModels[CHECK_MODEL],
        installed: checkModelPresent(checkModel) },
    ] : []),
  ];
  const neededMb = items.filter((item) => !item.installed).reduce((sum, item) => sum + item.sizeMb, 0);
  const free = freeMb();
  const npm = commandVersion('npm');
  const python = findPython(MAX_VOICE_PYTHON_MINOR);
  const environmentsReady = items.filter((item) => /Python/.test(item.name)).every((item) => item.installed);
  const nodeReady = Number(process.versions.node.split('.')[0]) >= MIN_NODE_MAJOR;
  const checks = [
    { name: 'Node.js', passed: nodeReady, detail: process.versions.node,
      problem: `Node.js ${MIN_NODE_MAJOR} or newer is required. Install it from https://nodejs.org/, then run setup again.` },
    { name: 'npm', passed: Boolean(npm), detail: npm ?? 'not found',
      problem: 'npm was not found. It comes with Node.js: install Node.js from https://nodejs.org/, open a new terminal, and run setup again.' },
    { name: 'Python', passed: Boolean(python) || environmentsReady,
      detail: python ? `${python.version} (${python.path})` : environmentsReady ? 'environments already installed' : 'no suitable version',
      problem: python || environmentsReady ? null : pythonAdvice('narration', MAX_VOICE_PYTHON_MINOR) },
    { name: 'Disk space', passed: free === null || free >= neededMb + (neededMb ? SPARE_MB : 0),
      detail: free === null ? 'not measured' : `${gigabytes(free)} free${neededMb ? `, about ${gigabytes(neededMb)} to add` : ''}`,
      problem: `Setup needs about ${gigabytes(neededMb + SPARE_MB)} free on the drive with ${demoVideoHome()}. Free some space, then run setup again.` },
  ];
  return { checks: checks.map(({ problem, ...check }) => check), items, neededMb,
    problems: checks.filter((check) => !check.passed).map((check) => check.problem) };
}

// What a failed step's output means for the user; the first match counts.
const EXPLANATIONS = [
  [/ENOSPC|No space left on device|not enough space on the disk/i, 'The disk is full. Free some space, then run setup again.'],
  [/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|ECONNREFUSED|fetch failed|Temporary failure in name resolution|getaddrinfo|NameResolutionError/i,
    'A download could not reach the internet. Check the connection, or the proxy settings on a company network, then run setup again.'],
  [/CERTIFICATE_VERIFY_FAILED|self.signed certificate|UNABLE_TO_GET_ISSUER_CERT/i,
    'A download was refused because of a certificate, which usually means a company proxy. Ask your administrator for its root certificate.'],
  [/ensurepip is not available|python3-venv/i, 'Python cannot create environments yet. Run: sudo apt install python3-venv, then run setup again.'],
  [/Host system is missing dependencies|install-deps|error while loading shared libraries/i,
    'Chromium needs system libraries. Run: sudo npx playwright install-deps chromium, then run setup again.'],
  [/EACCES|EPERM|EBUSY|Permission denied|Access is denied/i,
    'A file could not be changed. Close other Demo Video Studio recordings and terminals, then run setup again.'],
];

/** Plain-language reason for a failed step, or its last output line when the cause is not a known one. */
export function explainFailure(output) {
  const known = EXPLANATIONS.find(([pattern]) => pattern.test(output));
  if (known) return known[1];
  const lines = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  // An uncaught error prints its message first and a stack trace after it, which says nothing to a user.
  const reason = (line) => /^\[cause\]: (?:\w*Error)(?: \[\w+\])?: (.+)/.exec(line)?.[1];
  // The last cause is where it began; a failed command's own cause only repeats the command.
  const cause = lines.map(reason).filter((text) => text && !/^Command failed/.test(text)).at(-1);
  const thrown = cause ?? lines.map((line) => /^(?:\w*Error)(?: \[\w+\])?: (.+)/.exec(line)?.[1]).find(Boolean);
  return thrown ?? lines.findLast((line) => /error|failed|refus|require|missing|differ|expected|✘/i.test(line)) ?? lines.at(-1)
    ?? 'The step stopped without a message.';
}

/** Run one pipeline script in `cwd`, adding its output to the log; a failure throws the reason in plain words. */
function runStep(script, args, { cwd, log }) {
  return new Promise((resolve, reject) => {
    fs.appendFileSync(log, `\n> ${path.basename(script)} ${args.join(' ')}\n`);
    const child = spawn(process.execPath, [script, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8').on('data', (chunk) => {
        output += chunk;
        fs.appendFileSync(log, chunk);
      });
    }
    child.once('error', reject);
    child.once('close', (code) => (code === 0 ? resolve(output) : reject(new Error(explainFailure(output)))));
  });
}

/** The recording definition of the test video, about ten seconds long. Its voice is fixed, whatever the user's defaults are. */
export function testDefinition(url) {
  return {
    url, viewport: { width: 1280, height: 720 }, outputSize: { width: 2560, height: 1440 }, outputFormat: 'mp4',
    cursor: { style: 'pointer', size: 42, motion: 'human' }, chrome: { url: 'Demo Video Studio' },
    background: { color: '#0b1020', borderRadius: 16, padding: 32 },
    narrationConfig: { engine: 'kokoro', kokoroVoice: DEFAULT_KOKORO_VOICE, kokoroPrecision: DEFAULT_KOKORO_PRECISION, speed: 1,
      fallbackEngine: null },
    quality: { encoder: 'libx264' },
    steps: [
      { action: 'wait', ms: 400, narration: 'Welcome to Demo Video Studio.' },
      { action: 'click', selector: '#finish', narration: 'This short video was recorded and narrated on your computer.' },
      { action: 'assert', selector: '#status', kind: 'text', text: 'Your studio is ready.' },
      { action: 'wait', ms: 400, narration: 'Your studio is ready.' },
    ],
  };
}

const script = (name) => path.join(runtimeScriptsDir(), name);

/** Folder of the test video; setup replaces only its own files there. */
function testDir() {
  return path.join(demoVideoHome(), TEST_NAME);
}

/** Record, narrate, and render the test video; returns the files the checks read. */
async function makeTestVideo(log) {
  const cwd = testDir();
  fs.mkdirSync(path.join(cwd, 'demo', 'output'), { recursive: true });
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(TEST_PAGE);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const files = { definition: path.join(cwd, 'demo', `${TEST_NAME}.recording.json`),
    video: path.join(cwd, 'demo', 'output', `${TEST_NAME}.mp4`), captions: path.join(cwd, 'demo', 'output', `${TEST_NAME}.srt`) };
  for (const file of [files.video, files.captions]) fs.rmSync(file, { force: true });
  try {
    fs.writeFileSync(files.definition, `${JSON.stringify(testDefinition(`http://127.0.0.1:${server.address().port}`), null, 2)}\n`);
    await runStep(script('generate-narration.mjs'), [files.definition], { cwd, log });
    await runStep(script('compile-video.mjs'), [files.definition], { cwd, log });
    await runStep(script('generate-subtitles.mjs'), [files.captions, files.definition], { cwd, log });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  return files;
}

/**
 * Install what is missing and prove it with the test video. `bootstrap` is the script that fills the isolated runtime,
 * and `onStep(label, state, seconds)` reports each step's "start" and "done". Returns the test files and the log's path.
 */
export async function runSetup({ bootstrap, checkNarration = true, checkModel = CHECK_MODEL, onStep = () => {} }) {
  const home = demoVideoHome();
  fs.mkdirSync(home, { recursive: true });
  const log = path.join(home, 'setup.log');
  fs.writeFileSync(log, `Demo Video Studio setup, ${new Date().toISOString()}\n`);
  let files;
  const steps = [
    ['Install the recorder and Chromium', () => runStep(bootstrap, [], { cwd: home, log })],
    ['Install the Kokoro voice', () => runStep(script('studio.mjs'), ['voices', 'get', DEFAULT_KOKORO_VOICE,
      '--precision', DEFAULT_KOKORO_PRECISION], { cwd: home, log })],
    ['Record, narrate, and render a short test video', async () => {
      files = await makeTestVideo(log);
    }],
    ...(checkNarration ? [['Check every spoken word', () => runStep(script('verify-narration.mjs'), [files.definition, '--video', files.video,
      '--srt', files.captions, '--model', checkModel], { cwd: testDir(), log })]] : []),
    ['Check the finished video', () => runStep(script('verify-video.mjs'), [files.video], { cwd: testDir(), log })],
  ];
  for (const [index, [label, run]] of steps.entries()) {
    const name = `[${index + 1}/${steps.length}] ${label}`;
    onStep(name, 'start');
    const started = Date.now();
    try {
      await run();
    } catch (error) {
      throw Object.assign(new Error(`${label} failed. ${error.message}`, { cause: error }), { log });
    }
    onStep(name, 'done', Math.round((Date.now() - started) / 1000));
  }
  return { video: files.video, captions: files.captions, log };
}
