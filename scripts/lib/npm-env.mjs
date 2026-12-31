// The isolated runtime in ~/.demo_video: npm packages, the Chromium browser, and the synced pipeline scripts.
// Nothing here imports an npm package, so it also works before the first setup.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';

const REQUIRED_DEPS = {
  testreel: '^0.2.0',
  playwright: '^1.40.0',
  'ffmpeg-static': '^5.2.0',
  'ffprobe-static': '^3.1.0',
  'tiny-tts': '^5.0.0',
};
export const MIN_NODE_MAJOR = 20;

export function demoVideoHome() {
  return path.join(os.homedir(), '.demo_video');
}

export function browsersDir(home = demoVideoHome()) {
  return path.join(home, 'browsers');
}

export function projectCacheDir(home = demoVideoHome()) {
  const hash = crypto.createHash('sha1').update(path.resolve(process.cwd())).digest('hex').slice(0, 10);
  const directory = path.join(home, 'cache', hash);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, '.project-path'), path.resolve(process.cwd()));
  return directory;
}

/** Marks an npm install that has not finished, so one that was stopped halfway is done again. */
function unfinishedInstall(home) {
  return path.join(home, '.npm-install-unfinished');
}

/** Whether the ffmpeg-static package holds the program that its own install script downloads. */
function ffmpegDownloaded(home) {
  const folder = path.join(home, 'node_modules', 'ffmpeg-static');
  return Boolean(process.env.FFMPEG_BIN) || ['ffmpeg', 'ffmpeg.exe'].some((name) => fs.existsSync(path.join(folder, name)));
}

/** Whether every npm package the pipeline needs is installed. */
export function dependenciesInstalled(home = demoVideoHome()) {
  return !fs.existsSync(unfinishedInstall(home)) && ffmpegDownloaded(home) && Object.keys(REQUIRED_DEPS).every((dependency) =>
    fs.existsSync(path.join(home, 'node_modules', dependency, 'package.json')),
  );
}

/**
 * Whether the browsers that the installed Playwright drives are complete: Chromium, the smaller build it starts without
 * a window, and its FFmpeg. Playwright marks each finished download.
 */
export function chromiumInstalled(browserPath = browsersDir(), home = demoVideoHome()) {
  const list = path.join(home, 'node_modules', 'playwright-core', 'browsers.json');
  if (!fs.existsSync(list)) return false;
  const { browsers } = JSON.parse(fs.readFileSync(list, 'utf8'));
  return browsers.filter(({ name }) => ['chromium', 'chromium-headless-shell', 'ffmpeg'].includes(name))
    .every(({ name, revision, revisionOverrides = {} }) => [revision, ...Object.values(revisionOverrides)].some((number) =>
      fs.existsSync(path.join(browserPath, `${name.replaceAll('-', '_')}-${number}`, 'INSTALLATION_COMPLETE'))));
}

/** Load a CommonJS package of the isolated runtime from any copy of the scripts; null before it is installed. */
export function runtimePackage(name) {
  try {
    return createRequire(path.join(demoVideoHome(), 'package.json'))(name);
  } catch (error) {
    if (error.code === 'MODULE_NOT_FOUND') return null;
    throw error;
  }
}

/** Folder of the synced pipeline scripts, which can import the runtime's npm packages. */
export function runtimeScriptsDir() {
  return path.join(demoVideoHome(), 'scripts');
}

function scriptFiles(folder) {
  if (!fs.existsSync(folder)) return [];
  return fs.readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && path.basename(entry.parentPath ?? entry.path) !== '__pycache__')
    .map((entry) => path.relative(folder, path.join(entry.parentPath ?? entry.path, entry.name))).sort();
}

function sameScripts(left, right) {
  const files = scriptFiles(left);
  return JSON.stringify(files) === JSON.stringify(scriptFiles(right))
    && files.every((file) => fs.readFileSync(path.join(left, file)).equals(fs.readFileSync(path.join(right, file))));
}

/** The folder a path leads to: Node starts a script from its resolved path, while the home folder can be a link. */
function resolvedFolder(folder) {
  return fs.existsSync(folder) ? fs.realpathSync.native(folder) : path.resolve(folder);
}

/**
 * Copy the pipeline scripts in `source` to the isolated runtime. Returns "synced", "unchanged", or "isolated" when
 * `source` already is the runtime's copy.
 */
export function syncScripts(source) {
  const target = runtimeScriptsDir();
  if (resolvedFolder(source) === resolvedFolder(target)) return 'isolated';
  if (sameScripts(source, target)) return 'unchanged';
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(source, target, { recursive: true });
  return 'synced';
}

/**
 * Add the pipeline's npm packages to the runtime's package.json, keeping everything else in it.
 * Returns whether the file changed, which means npm has something to install.
 */
export function updateRuntimeManifest(packagePath, required = REQUIRED_DEPS) {
  let manifest = { name: 'demo-video-studio-runtime', private: true };
  if (fs.existsSync(packagePath)) {
    try {
      manifest = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
    } catch (error) {
      throw new Error(`${packagePath} is not valid JSON (${error.message}). Correct it, or delete it to have it written again.`,
        { cause: error });
    }
  }
  const outdated = Object.entries(required).filter(([name, range]) => manifest.dependencies?.[name] !== range);
  if (!outdated.length) return false;
  manifest.dependencies = { ...manifest.dependencies, ...Object.fromEntries(outdated) };
  fs.writeFileSync(packagePath, `${JSON.stringify(manifest, null, 2)}\n`);
  return true;
}

function runNpm(command, home, failure, env = process.env) {
  try {
    execSync(command, { cwd: home, stdio: 'inherit', env });
  } catch (error) {
    throw new Error(`${failure} The messages above give the cause; check the internet connection and free disk space, then run this again.`,
      { cause: error });
  }
}

/** Install the npm packages and Chromium into the isolated runtime when they are missing or out of date. */
export function ensureIsolatedDeps() {
  const home = demoVideoHome();
  fs.mkdirSync(home, { recursive: true });
  const packagePath = path.join(home, 'package.json');
  const manifestBefore = fs.existsSync(packagePath) ? fs.readFileSync(packagePath) : null;
  const installPackages = updateRuntimeManifest(packagePath) || !dependenciesInstalled(home);
  if (installPackages) {
    console.log(`[bootstrap] installing pipeline packages in ${home} ...`);
    fs.writeFileSync(unfinishedInstall(home), '');
    // npm takes a package whose install script never finished for a complete one, unless the package is gone.
    if (!ffmpegDownloaded(home)) {
      fs.rmSync(path.join(home, 'node_modules', 'ffmpeg-static'), { recursive: true, force: true });
      fs.rmSync(path.join(home, 'node_modules', '.package-lock.json'), { force: true });
    }
    try {
      // The install scripts fetch FFmpeg, so a user setting that turns scripts off must not apply here.
      runNpm('npm install --no-audit --no-fund --ignore-scripts=false', home, 'npm did not install the pipeline packages.');
      fs.rmSync(unfinishedInstall(home), { force: true });
    } catch (error) {
      // The next run must see the packages as still missing, so the earlier manifest comes back.
      if (manifestBefore) fs.writeFileSync(packagePath, manifestBefore);
      else fs.rmSync(packagePath, { force: true });
      throw error;
    }
  } else {
    console.log('[bootstrap] pipeline packages already installed.');
  }
  const browserPath = browsersDir(home);
  // A new Playwright version needs its own Chromium build; the installer does nothing when that build is present.
  if (installPackages || !chromiumInstalled(browserPath)) {
    console.log(`[bootstrap] installing Chromium into ${browserPath} ...`);
    runNpm('npx playwright install chromium', home, 'Playwright did not install Chromium.',
      { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browserPath });
  } else {
    console.log('[bootstrap] Chromium already installed.');
  }
  return { home, browsers: browserPath };
}
