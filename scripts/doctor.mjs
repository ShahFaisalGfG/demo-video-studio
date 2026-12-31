// Reports what is installed, what is missing, and the next step. It installs nothing and imports no npm package, so it
// also runs before the first setup. `studio.mjs status` runs this script.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { alignEnvReady } from './lib/align-venv.mjs';
import { ccgenCommand } from './lib/ccgen-env.mjs';
import { CLONE_MODELS, cloneEnvReady, hasNvidiaGpu, listVoiceProfiles } from './lib/clone-env.mjs';
import { KOKORO_SPEC, kokoroModelsPresent, kokoroVenvDir } from './lib/kokoro-env.mjs';
import { MIN_NODE_MAJOR, browsersDir, chromiumInstalled, demoVideoHome, runtimePackage } from './lib/npm-env.mjs';
import { MAX_VOICE_PYTHON_MINOR, MIN_PYTHON_MINOR, findPython, venvBin, venvReady } from './lib/python-venv.mjs';
import { CHECK_MODEL, checkModelPresent } from './lib/setup.mjs';
import { updateCheckSummary } from './lib/update-check.mjs';
import { describeUserConfig } from './lib/user-config.mjs';

if (process.argv.includes('--help')) {
  console.log('Usage: node doctor.mjs [--json]\nShows what is installed, what is missing, and the next step.');
  process.exit();
}

const setupCommand = `node "${path.join(path.dirname(fileURLToPath(import.meta.url)), 'studio.mjs')}" setup`;
const checks = [];
function add(name, passed, level, detail) {
  checks.push({ name, passed, level, detail });
}

const nodeReady = Number(process.versions.node.split('.')[0]) >= MIN_NODE_MAJOR;
add('Node.js', nodeReady, 'required', `v${process.versions.node}; requires ${MIN_NODE_MAJOR} or newer`);
add('Operating system', ['win32', 'linux', 'darwin'].includes(process.platform), 'required', `${process.platform}/${process.arch}`);
const ffmpegPath = runtimePackage('ffmpeg-static');
const ffmpegReady = Boolean(ffmpegPath && fs.existsSync(ffmpegPath));
add('Bundled FFmpeg', ffmpegReady, 'required', ffmpegReady ? ffmpegPath : 'installed by setup');
const browserReady = chromiumInstalled();
add('Chromium', browserReady, 'web', browserReady ? browsersDir() : 'installed by setup');
const kokoroReady = venvReady(kokoroVenvDir(), KOKORO_SPEC.imports, KOKORO_SPEC.check) && kokoroModelsPresent();
const python = findPython(MAX_VOICE_PYTHON_MINOR);
add('Python', Boolean(python), 'narration-desktop', python ? `${python.version} (${python.path})`
  : `not found; narration and desktop recording need Python 3.${MIN_PYTHON_MINOR} to 3.${MAX_VOICE_PYTHON_MINOR}`);
add('Kokoro narration (default engine)', kokoroReady, 'narration', kokoroReady
  ? 'full-precision model with 54 voices' : 'installed by setup, or on the first narration');
const checkReady = alignEnvReady() && checkModelPresent(CHECK_MODEL);
add('Narration checking', checkReady, 'recommended', checkReady ? `speech recognition with ${CHECK_MODEL}` : 'installed by setup, or on the first check');
const piperReady = fs.existsSync(venvBin(path.join(demoVideoHome(), '.demovideo_venv'), 'piper'));
add('Piper narration (second engine)', piperReady, 'narration', piperReady
  ? 'installed' : 'installs when engine or fallbackEngine is "piper"');

const installedClones = Object.keys(CLONE_MODELS).filter((name) => cloneEnvReady(name));
add('Voice cloning (optional)', true, 'optional', `${installedClones.length ? `installed: ${installedClones.join(', ')}` : 'not installed'}; `
  + `${listVoiceProfiles().length} voice profile(s); ${hasNvidiaGpu() ? 'NVIDIA GPU found, so "auto" uses Qwen3-TTS' : 'no NVIDIA GPU, so "auto" uses NeuTTS Air on the CPU'}`);

const ccgen = ccgenCommand();
add('CC-Gen-Ultimate voices (optional)', true, 'optional', ccgen ? `found: ${ccgen[0]}` : 'the app is not installed; nothing here needs it');

let devices = '';
if (ffmpegReady) {
  try {
    devices = execFileSync(ffmpegPath, ['-hide_banner', '-devices'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    devices = `${error.stdout ?? ''}${error.stderr ?? ''}`;
  }
}
if (process.platform === 'win32') add('Desktop capture', devices.includes('gdigrab'), 'desktop', 'Windows gdigrab');
if (process.platform === 'darwin') add('Desktop capture', devices.includes('avfoundation'), 'desktop', 'macOS avfoundation; Screen Recording and Accessibility permissions required');
if (process.platform === 'linux') {
  const wayland = Boolean(process.env.WAYLAND_DISPLAY);
  add('Desktop capture', devices.includes('x11grab') && Boolean(process.env.DISPLAY), 'desktop',
    wayland ? 'Wayland detected; use an X11 session, OBS/portal capture, or --reuse-video' : `X11 display ${process.env.DISPLAY ?? 'missing'}`);
}
try {
  const disk = fs.statfsSync(demoVideoHome());
  const availableGb = disk.bavail * disk.bsize / 1024 ** 3;
  add('Free cache space', availableGb >= 4, 'recommended', `${availableGb.toFixed(1)} GB available`);
} catch {
  add('Free cache space', true, 'recommended', 'not measured');
}
try {
  const changed = describeUserConfig().filter((setting) => setting.changed);
  add('Your defaults', true, 'optional', changed.length ? changed.map(({ key, value }) => `${key} ${value}`).join(', ') : 'built-in values');
} catch (error) {
  add('Your defaults', false, 'required', error.message);
}
const update = updateCheckSummary();
add('Up to date', update.passed, 'recommended', update.detail);

const passed = checks.every((check) => check.level !== 'required' || check.passed);
// Ready means a narrated web video can be made now, without another download.
const ready = passed && browserReady && kokoroReady;
const next = ready ? null : `Run: ${setupCommand}`;
if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ platform: process.platform, passed, ready, next, checks }, null, 2));
} else {
  for (const check of checks) console.log(`${check.passed ? 'PASS' : 'WARN'} ${check.name}: ${check.detail}`);
  console.log(`\n${ready ? 'Demo Video Studio is ready.' : `Demo Video Studio is not ready yet. ${next}`}`);
}
if (!passed) process.exitCode = 1;
