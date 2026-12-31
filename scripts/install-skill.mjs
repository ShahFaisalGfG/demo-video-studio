// Copies this skill into the skill folders of the agents on this computer. The updater runs it with --force --host <name>.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { LEGACY_SKILL_ID, SKILL_ID, backupFolder, listBackups, skillHostRoots } from './lib/skill-hosts.mjs';

const skillRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const roots = skillHostRoots();
const HELP = `Usage: node install-skill.mjs [--host <name>] [--destination <skills folder>] [--force]

Installs ${SKILL_ID} for each agent found on this computer: Claude Code (~/.claude), Codex (~/.codex), Cursor (~/.cursor),
and agents that read ~/.agents.

  --host <name>          install for one agent: ${Object.keys(roots).join(', ')}, or all four with "all"
  --destination <path>   install into another skills folder
  --force                replace an existing copy; the earlier one is kept in ~/.demo_video/backups`;

/** Move a folder to a new path, copying it when the new path is on another drive. */
function moveFolder(source, destination) {
  if (fs.existsSync(destination)) throw new Error(`${destination} already exists`);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  try {
    fs.renameSync(source, destination);
    return;
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
  }
  try {
    fs.cpSync(source, destination, { recursive: true, verbatimSymlinks: true });
  } catch (error) {
    fs.rmSync(destination, { recursive: true, force: true });
    throw error;
  }
  fs.rmSync(source, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

/** Move backups that earlier versions kept beside the installed copy, where hosts load them as skills. */
function moveLeftoverBackups(skillsFolder, backups) {
  for (const name of listBackups(skillsFolder)) {
    const source = path.join(skillsFolder, name);
    if (source === skillRoot) continue; // This install runs from that backup; the next install moves it.
    try {
      moveFolder(source, path.join(backups, name));
      console.log(`[install] moved earlier backup ${source} to ${backups}`);
    } catch (error) {
      console.warn(`[install] left earlier backup ${source} in place: ${error.message}`);
    }
  }
}

/** A timestamped backup path in `backups` for a copy installed under `id`. */
function backupPath(backups, id) {
  return path.join(backups, `${id}.backup-${new Date().toISOString().replace(/[:.]/g, '-')}`);
}

/**
 * Move a copy installed under the skill's former name out of the skill folder, where hosts would load it as a
 * second skill. Releases up to 1.7.0 installed demo-video; their updater runs this script, so it migrates them.
 */
function moveLegacyCopy(folder, backups) {
  const legacy = path.join(folder, LEGACY_SKILL_ID);
  if (!fs.existsSync(legacy) || legacy === skillRoot) return;
  const backup = backupPath(backups, LEGACY_SKILL_ID);
  moveFolder(legacy, backup);
  console.log(`[install] ${LEGACY_SKILL_ID} is now ${SKILL_ID}; moved the earlier copy ${legacy} to ${backup}`);
}

/**
 * Install into skillsFolder/demo-video-studio; with `force`, the replaced copy moves to the backup folder.
 * Returns false when an existing copy was left in place.
 */
function copySkill(skillsFolder, force) {
  const folder = path.resolve(skillsFolder);
  const target = path.join(folder, SKILL_ID);
  const backups = backupFolder(folder);
  moveLeftoverBackups(folder, backups);
  if (target === skillRoot) {
    console.log(`[install] already installed at ${target}`);
    return true;
  }
  const replaces = fs.existsSync(target);
  if (replaces && !force) {
    console.error(`[install] kept the copy at ${target}. Run this again with --force to replace it.`);
    return false;
  }
  fs.mkdirSync(folder, { recursive: true });
  // The new copy is complete before the working one moves, so a full disk or a stopped run never leaves half a skill.
  const incoming = path.join(folder, `.${SKILL_ID}.partial`);
  const backup = backupPath(backups, SKILL_ID);
  fs.rmSync(incoming, { recursive: true, force: true });
  try {
    fs.cpSync(skillRoot, incoming, { recursive: true, filter: (source) => source === skillRoot
      || (!['.git', 'dist', '__pycache__', 'research', 'node_modules'].includes(path.basename(source)) && !source.endsWith('.partial')) });
    if (replaces) moveFolder(target, backup);
    try {
      moveFolder(incoming, target);
    } catch (error) {
      if (replaces) moveFolder(backup, target);
      throw error;
    }
  } finally {
    fs.rmSync(incoming, { recursive: true, force: true });
  }
  if (replaces) console.log(`[install] preserved previous copy at ${backup}`);
  moveLegacyCopy(folder, backups);
  console.log(`[install] installed ${target}`);
  return true;
}

/** Skill folders to install into: the named one, or those of the agents whose own folder exists. */
function targetFolders({ host, destination }) {
  if (host !== undefined && destination !== undefined) throw new Error('Use --host or --destination, not both.');
  if (destination !== undefined) return [destination];
  if (host === 'all') return Object.values(roots);
  if (host !== undefined) {
    if (!Object.hasOwn(roots, host)) throw new Error(`Unknown host ${host}. Use ${Object.keys(roots).join(', ')}, or all.`);
    return [roots[host]];
  }
  const found = Object.values(roots).filter((folder) => fs.existsSync(path.dirname(folder)));
  if (!found.length) throw new Error(`No supported agent was found. Name one with --host ${Object.keys(roots).join('|')}, or give a skills folder with --destination.`);
  return found;
}

/** Install into every folder; one that fails or keeps its copy does not stop the others. */
function install(folders, force) {
  let installed = 0;
  let failed = false;
  for (const folder of folders) {
    try {
      if (copySkill(folder, force)) installed += 1;
    } catch (error) {
      failed = true;
      console.error(`[install] ${folder}: ${error.message}`);
    }
  }
  if (installed && !force) console.log(`[install] next, ask your agent: "set up ${SKILL_ID}"`);
  if (failed || !installed) process.exitCode = 1;
}

try {
  const { values } = parseArgs({ options: { host: { type: 'string' }, destination: { type: 'string' }, force: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' } } });
  if (values.help) console.log(HELP);
  else install(targetFolders(values), values.force);
} catch (error) {
  console.error(`[install] ${error.message}`);
  process.exitCode = 1;
}
