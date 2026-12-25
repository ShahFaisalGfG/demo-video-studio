// Bootstraps the fully isolated ~/.demo_video environment this skill uses
// for ALL of its tooling - npm packages, the Chromium browser binary, and
// (lazily, on first synthesis) the Python environments and voice models.
// Nothing this skill needs is ever installed into the project you're
// generating a demo for. studio.mjs setup runs this first, then installs the
// default voice and proves the result with a short video.
//
// Always run this first, every time a demo video is generated - it's a fast
// no-op if everything's already in place (a handful of existence checks),
// and self-heals anything that's missing without needing to be told what.
//
// IMPORTANT: run this via its original bundled location, e.g.
//   node "${CLAUDE_SKILL_DIR}/scripts/bootstrap.mjs"
// not via the copy it creates at ~/.demo_video/scripts/bootstrap.mjs - this
// file locates its sibling scripts relative to its own path specifically so
// it can sync them forward; running the copy would just sync it to itself.
//
// Once a day it also checks for a newer signed release and prints one line
// naming the update command when there is one. Network failures stay silent,
// and DEMO_VIDEO_NO_UPDATE_CHECK=1 skips the check.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MIN_NODE_MAJOR, demoVideoHome, ensureIsolatedDeps, runtimeScriptsDir, syncScripts } from './lib/npm-env.mjs';
import { checkForUpdate, readSkillVersion } from './lib/update-check.mjs';
import { SKILL_ID } from './lib/skill-hosts.mjs';

const sourceScriptsDir = path.dirname(fileURLToPath(import.meta.url));

/** Print the one-line update notice when a newer signed release exists. */
async function announceUpdate() {
  let skillVersion;
  try {
    skillVersion = readSkillVersion(path.dirname(sourceScriptsDir));
  } catch {
    return; // The synced copy under ~/.demo_video has no VERSION file, so it has nothing to compare.
  }
  const update = await checkForUpdate(skillVersion);
  if (update.status === 'update-available') {
    console.log(`[bootstrap] ${SKILL_ID} ${update.latest} is available (installed: ${update.current}). `
      + `To update, run: node "${path.join(sourceScriptsDir, 'update-skill.mjs')}"`);
  }
}

async function bootstrap() {
  if (Number(process.versions.node.split('.')[0]) < MIN_NODE_MAJOR) {
    throw new Error(`Node.js ${MIN_NODE_MAJOR} or newer is required; this is ${process.versions.node}. Install it from https://nodejs.org/.`);
  }
  const synced = syncScripts(sourceScriptsDir);
  console.log(synced === 'isolated'
    ? '[bootstrap] already running from the isolated location; skipping script sync. '
      + 'Run this from its original skill location instead to pick up updates.'
    : `[bootstrap] pipeline scripts ${synced === 'synced' ? 'synced to' : 'up to date in'} ${runtimeScriptsDir()}`);
  ensureIsolatedDeps();
  await announceUpdate();
  console.log(`[bootstrap] ready: ${demoVideoHome()}`);
}

if (process.argv.includes('--help')) {
  console.log('Usage: node bootstrap.mjs\nSyncs the pipeline scripts and installs the npm packages and Chromium into ~/.demo_video.');
} else {
  try {
    await bootstrap();
  } catch (error) {
    console.error(`[bootstrap] ${error.message}`);
    process.exitCode = 1;
  }
}
