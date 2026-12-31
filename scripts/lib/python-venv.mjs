// Shared lifecycle for the isolated Python environments under ~/.demo_video.
//
// Each feature (Kokoro, Piper, alignment, OCR, desktop input) owns one venv.
// This module finds a system interpreter, creates the venv when it is missing,
// rebuilds it when its interpreter no longer starts (a common result of a
// system Python upgrade), and installs the feature's packages when its import
// check fails. Results are cached per venv for the rest of the process.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ready = new Map();

/** Oldest supported Python 3 minor version, and the newest one that Kokoro and the cloning engines install on. */
export const MIN_PYTHON_MINOR = 10;
export const MAX_VOICE_PYTHON_MINOR = 13;

/** Installed commands to try: the usual names first, then the versioned ones, which find an older Python beside a newer one. */
function pythonCommands() {
  const minors = [13, 12, 11, 10];
  return [['python3'], ['python'], ...(process.platform === 'win32'
    ? [['py', '-3'], ...minors.map((minor) => ['py', `-3.${minor}`])] : minors.map((minor) => [`python3.${minor}`]))];
}

const probed = new Map();

/** The interpreter behind a command as { path, version, minor }, or null when it does not run Python 3. */
function probePython([command, ...args]) {
  const key = [command, ...args].join(' ');
  if (!probed.has(key)) {
    let found = null;
    try {
      const report = JSON.parse(execFileSync(command, [...args, '-I', '-c',
        'import json, platform, sys; print(json.dumps([sys.executable, platform.python_version(), *sys.version_info[:2]]))'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000 }));
      if (report[2] === 3) found = { path: report[0], version: report[1], minor: report[3] };
    } catch {
      // Not installed, or a store placeholder that only opens an install page: try the next command.
    }
    probed.set(key, found);
  }
  return probed.get(key);
}

/** The first installed Python 3 from 3.10 up to `maxMinor` as { path, version, minor }, or null. */
export function findPython(maxMinor = Infinity) {
  for (const command of pythonCommands()) {
    const python = probePython(command);
    if (python && python.minor >= MIN_PYTHON_MINOR && python.minor <= maxMinor) return python;
  }
  return null;
}

/** What to tell a user who has no suitable Python, naming the versions that were found. */
export function pythonAdvice(purpose, maxMinor = Infinity) {
  const range = Number.isFinite(maxMinor) ? `Python 3.${MIN_PYTHON_MINOR} to 3.${maxMinor}` : `Python 3.${MIN_PYTHON_MINOR} or newer`;
  const found = [...new Set(pythonCommands().map((command) => probePython(command)?.version).filter(Boolean))];
  const install = Number.isFinite(maxMinor) ? `3.${Math.min(12, maxMinor)}` : '3.12';
  return `${range} is required for ${purpose}; ${found.length ? `this computer has only ${found.join(', ')}` : 'no Python was found'}. `
    + `Install Python ${install} from https://www.python.org/downloads/ (it can sit beside another version), then run this again.`;
}

/** Return the path of a system interpreter between 3.10 and `maxMinor`, or explain what to install. */
export function systemPython(purpose, maxMinor = Infinity) {
  const python = findPython(maxMinor);
  if (!python) throw new Error(pythonAdvice(purpose, maxMinor));
  return python.path;
}

/** Run an installer command; its output goes to stderr so a caller's stdout stays its own, and a failure says what failed. */
export function runInstaller(command, args, failure) {
  try {
    execFileSync(command, args, { stdio: ['ignore', 2, 2] });
  } catch (error) {
    throw new Error(`${failure} The messages above give the cause; check the internet connection and free disk space, then run this again.`,
      { cause: error });
  }
}

/** Create a venv. The installer runs isolated, so a module in the user's project can't stand in for one of Python's. */
export function createEnvironment(venvDir, python, failure) {
  fs.mkdirSync(path.dirname(venvDir), { recursive: true });
  try {
    runInstaller(python, ['-I', '-m', 'venv', venvDir], failure);
  } catch (error) {
    // Debian without python3-venv leaves an environment that starts but has no pip.
    fs.rmSync(venvDir, { recursive: true, force: true });
    throw error;
  }
}

/** Return a console script or interpreter path inside a venv. */
export function venvBin(venvDir, exe) {
  return process.platform === 'win32'
    ? path.join(venvDir, 'Scripts', `${exe}.exe`)
    : path.join(venvDir, 'bin', exe);
}

/** Return the venv's interpreter path. */
export function venvPython(venvDir) {
  return venvBin(venvDir, 'python');
}

function runs(python, args) {
  try {
    execFileSync(python, args, { stdio: 'ignore', timeout: 120_000 });
    return true;
  } catch {
    return false;
  }
}

/** Interpreter arguments that import each module, then run an optional capability check such as a version test. */
function importCheck(imports, check) {
  return ['-I', '-c', [...imports.map((name) => `import ${name}`), ...(check ? [check] : [])].join('; ')];
}

/** Report whether a venv exists and imports its modules, without installing anything. */
export function venvReady(venvDir, imports, check) {
  const python = venvPython(venvDir);
  return fs.existsSync(python) && runs(python, importCheck(imports, check));
}

/**
 * Create, repair, or complete a venv until its import check passes.
 * `spec` holds `imports` (module names), `packages` (pip requirements), `purpose` (for messages), an optional
 * `check`: a Python statement that fails when installed packages are too old, so pip upgrades them in place, and an
 * optional `maxMinor`: the newest Python 3 minor version the packages install on.
 */
export function ensureVenv(venvDir, spec) {
  const key = `${venvDir}|${spec.imports.join(',')}`;
  if (ready.has(key)) return ready.get(key);
  const python = venvPython(venvDir);
  if (!venvReady(venvDir, spec.imports, spec.check)) {
    if (fs.existsSync(venvDir) && !runs(python, ['-I', '-m', 'pip', '--version'])) {
      console.warn(`[${spec.purpose}] ${venvDir} has no working interpreter or no pip; recreating it.`);
      fs.rmSync(venvDir, { recursive: true, force: true });
    }
    if (!fs.existsSync(python)) {
      console.log(`[${spec.purpose}] creating isolated environment at ${venvDir} ...`);
      createEnvironment(venvDir, systemPython(spec.purpose, spec.maxMinor),
        `Python could not create the environment for ${spec.purpose} at ${venvDir}.`);
    }
    console.log(`[${spec.purpose}] installing ${spec.packages.join(', ')} ...`);
    runInstaller(python, ['-I', '-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', ...spec.packages],
      `The packages for ${spec.purpose} did not install.`);
    if (!venvReady(venvDir, spec.imports, spec.check)) {
      throw new Error(`[${spec.purpose}] ${spec.imports.join(', ')} still fails to import in ${venvDir}.`);
    }
  }
  ready.set(key, python);
  return python;
}
