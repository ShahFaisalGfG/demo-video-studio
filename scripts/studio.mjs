// The one command for everyday requests: set the skill up, see its state, choose defaults, find and hear voices,
// and clone a voice.
//
//   node <skill-dir>/scripts/studio.mjs setup            first run, from the installed skill
//   node "$HOME/.demo_video/scripts/studio.mjs" voices   afterwards, from any folder
//
// Every command takes --help and --json. With --json, stdout holds one JSON object, or { "error": ... } with exit
// code 1, and progress goes to stderr.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { cloneDownload, guideClone, requireDownloadConsent } from './lib/clone-guide.mjs';
import { ensureKokoroEnv } from './lib/kokoro-env.mjs';
import { demoVideoHome, dependenciesInstalled, runtimeScriptsDir, syncScripts } from './lib/npm-env.mjs';
import { CHECK_MODEL, SIZES, gigabytes, planSetup, runSetup } from './lib/setup.mjs';
import { DEFAULT_ENGINE, disposeSynthesizer, ensurePiperVoice, synthesize, voiceLabel } from './lib/synthesize.mjs';
import { USER_SETTINGS, describeUserConfig, readUserConfig, resetUserConfig, setUserConfig, userConfigFile, withUserDefaults,
} from './lib/user-config.mjs';
import { narrationLanguage } from './lib/voice-language.mjs';
import { PROVIDERS, kokoroDownloadMb, listVoices, resolveVoice, sampleLine } from './lib/voices.mjs';

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
/** How the user runs this script after setup. "$HOME" works in PowerShell and in Bash; "~" does not in every shell. */
const COMMAND = 'node "$HOME/.demo_video/scripts/studio.mjs"';
const SETUP_COMMAND = `node "${path.join(scriptsDir, 'studio.mjs')}" setup`;

const flag = { type: 'boolean' };
const value = { type: 'string' };
const COMMON = { help: { type: 'boolean', short: 'h' }, json: flag };

const HELP = {
  studio: `Usage: node studio.mjs <command> [options]

  setup      install everything and prove it with a short narrated test video
  status     show what is installed and what is missing
  config     show or change your defaults, such as the voice
  voices     list voices, download one, or hear one
  clone      clone your own voice, one step at a time

Every command takes --help and --json.`,
  setup: `Usage: node studio.mjs setup [--plan] [--basic] [--check-model <name>] [--json]

Checks this computer, lists what it downloads with sizes, installs it into ~/.demo_video, then records, narrates,
renders, and checks a test video of about ten seconds. Safe to run again: it installs only what is missing.
Voice cloning is never installed here.

  --plan                 show the checks and the download sizes, and install nothing
  --basic                leave out narration checking, which saves about ${gigabytes(SIZES.checkEnvironment + SIZES.checkModels[CHECK_MODEL])}
  --check-model <name>   speech model for narration checking: ${Object.keys(SIZES.checkModels).join(' or ')} (default ${CHECK_MODEL})`,
  status: `Usage: node studio.mjs status [--json]

Shows what is installed, what is missing, and the next step.`,
  config: `Usage: node studio.mjs config [list] [--json]
       node studio.mjs config get <setting>
       node studio.mjs config set <setting> <value>       or: config set <setting>=<value> ...
       node studio.mjs config reset [<setting> ...]       without a name, every setting

Your defaults apply to every video that does not choose its own value. "voice" sets a voice by name, whatever its
engine: config set voice af_heart

Settings:
${Object.entries(USER_SETTINGS).map(([key, { about }]) => `  ${key.padEnd(18)}${about}`).join('\n')}`,
  voices: `Usage: node studio.mjs voices [--provider ${Object.keys(PROVIDERS).join('|')}] [--language <name or code>]
                              [--downloaded] [--cloned] [--json]
       node studio.mjs voices get <voice> [--precision fp32|fp16|int8]
       node studio.mjs voices preview <voice> [--text "..."] [--language <code>] [--output <file.wav>] [--no-play]

Lists the voices, downloads one, or speaks a sample line with one and plays it. The Piper list comes from the
internet once a day; --downloaded lists only what is on this computer.

  --precision   Kokoro model size (default: your kokoroPrecision setting)
  --language    for preview: the language a cloned or CC-Gen-Ultimate voice speaks
  --yes         for a cloned voice: agree to the download of its engine`,
  clone: `Usage: node studio.mjs clone <name> [one step] [--model <engine>] [--json]

Clones your own voice, or one you have written permission to use. Run it with only the name to see the next step and
its command. Each run does one step:

  --speaker "Full Name"     1. whose voice it is; prints the consent sentence with its one-time code
  --record reference        2. record the voice sample   (or --reference <file> for an existing recording)
  --record consent          3. record the consent        (or --consent <file>)
  --create                  4. check both recordings and create the voice
  --transcript "words"      correct the words heard in the voice sample

  --yes                     with --create: agree to the download of the engine
  --rights own|licensed     with --create: whose voice it is; "licensed" needs --evidence <file>
  --model <engine>          auto, qwen3-tts, neutts-air, xtts, or omnivoice
  --seconds <n>, --device <name>   with --record: length and microphone
  --no-watermark            with --create: leave the inaudible watermark out of the narration`,
};

/** Print a command's result: the object with --json, else its text. */
function report(options, result, text) {
  process.stdout.write(`${options.json ? JSON.stringify(result, null, 2) : text}\n`);
}

/** The one positional argument a command needs, with a plain error for none or too many. */
function onlyArgument(positionals, message) {
  if (positionals.length !== 1) throw new Error(message);
  return positionals[0];
}

/**
 * Run this command from the copy in ~/.demo_video when it needs the npm packages there. Returns false when this
 * already is that copy.
 */
function runInRuntime(args) {
  if (!dependenciesInstalled()) throw new Error(`Demo Video Studio is not set up yet. Run: ${SETUP_COMMAND}`);
  if (syncScripts(scriptsDir) === 'isolated') return false;
  process.exitCode = spawnSync(process.execPath, [path.join(runtimeScriptsDir(), 'studio.mjs'), ...args], { stdio: 'inherit' }).status ?? 1;
  return true;
}

async function setup(options) {
  const checkModel = options['check-model'] ?? CHECK_MODEL;
  if (!(checkModel in SIZES.checkModels)) throw new Error(`--check-model must be one of ${Object.keys(SIZES.checkModels).join(', ')}.`);
  const choice = { checkNarration: !options.basic, checkModel };
  const { checks, items, neededMb, problems } = planSetup(choice);
  console.log('Checking this computer');
  for (const check of checks) console.log(`  ${check.passed ? 'OK     ' : 'MISSING'}  ${check.name}: ${check.detail}`);
  console.log(`\nParts, kept in ${demoVideoHome()}`);
  for (const item of items) console.log(`  ${(item.installed ? 'installed' : gigabytes(item.sizeMb)).padEnd(10)} ${item.name}`);
  console.log(neededMb ? `  About ${gigabytes(neededMb)} on disk to add.` : '  Nothing to download.');
  if (options.plan) {
    report(options, { ready: !problems.length, checks, items, neededMb, problems },
      problems.length ? `\nFix this first:\n  ${problems.join('\n  ')}` : `\nTo ${neededMb ? 'install and test' : 'test'} it, run: ${SETUP_COMMAND}`);
    return;
  }
  if (problems.length) throw new Error(problems.join('\n'));
  console.log('');
  const result = await runSetup({ bootstrap: path.join(scriptsDir, 'bootstrap.mjs'), ...choice,
    onStep: (name, state, seconds) => console.log(state === 'start' ? `${name} ...` : `${' '.repeat(6)}done in ${seconds} s`) });
  report(options, { ready: true, ...result, checkedNarration: choice.checkNarration },
    `\nDemo Video Studio is ready. Test video:\n  ${result.video}\n\nAsk your agent for a video, or try:\n`
    + `  ${COMMAND} voices preview af_heart\n  ${COMMAND} config set voice af_heart`);
}

function status(options) {
  const { status: code } = spawnSync(process.execPath, [path.join(scriptsDir, 'doctor.mjs'), ...(options.json ? ['--json'] : [])], { stdio: 'inherit' });
  process.exitCode = code ?? 1;
}

/** Turn "key value" or "key=value ..." into changes; "voice" selects a voice of any engine by name. */
function readChanges(args) {
  const pairs = args.length === 2 && !args[0].includes('=') ? [args]
    : args.map((entry) => [entry.slice(0, entry.indexOf('=')), entry.slice(entry.indexOf('=') + 1), entry.includes('=')]);
  if (!pairs.length || pairs.some(([key, , valid = true]) => !valid || !key)) {
    throw new Error(`Give a setting and its value, for example: ${COMMAND} config set voice af_heart`);
  }
  return Object.assign({}, ...pairs.map(([key, entry]) => (key === 'voice' ? resolveVoice(entry).config : { [key]: entry })));
}

function config(options, [action = 'list', ...args]) {
  if (action === 'list' && !args.length) {
    const settings = describeUserConfig();
    const user = readUserConfig();
    const voice = voiceLabel(user.engine ?? DEFAULT_ENGINE, user);
    report(options, { file: userConfigFile(), voice, settings }, [`Voice: ${voice}`, '',
      ...settings.map(({ key, value: current, default: builtIn, changed, about }) =>
        `  ${key.padEnd(18)}${String(current).padEnd(20)}${about}${changed ? ` (built-in: ${builtIn})` : ''}`),
      '', `Change one: ${COMMAND} config set <setting> <value>`].join('\n'));
  } else if (action === 'get') {
    const key = onlyArgument(args, 'config get needs one setting name.');
    const user = readUserConfig();
    if (key !== 'voice' && !(key in USER_SETTINGS)) throw new Error(`"${key}" is not a setting. Settings: voice, ${Object.keys(USER_SETTINGS).join(', ')}.`);
    const current = key === 'voice' ? voiceLabel(user.engine ?? DEFAULT_ENGINE, user) : user[key] ?? USER_SETTINGS[key].default;
    report(options, { key, value: current }, String(current));
  } else if (action === 'set') {
    const changes = readChanges(args);
    const saved = setUserConfig(changes);
    report(options, { saved, file: userConfigFile() }, `Saved: ${Object.keys(changes).map((key) => `${key} = ${saved[key]}`).join(', ')}\n`
      + 'Videos that choose their own value keep it. Narrate an existing video again to use the new default.');
  } else if (action === 'reset') {
    const saved = resetUserConfig(args.flatMap((key) => (key === 'voice' ? ['engine', 'kokoroVoice', 'piperVoice', 'speaker', 'cloneVoice', 'cloneModel', 'ccgenVoice', 'ccgenModel', 'ccgenLanguage'] : [key])));
    report(options, { saved, file: userConfigFile() }, args.length ? `Back to the built-in value: ${args.join(', ')}` : 'Every setting is back to its built-in value.');
  } else throw new Error(`Use config list, get, set, or reset.\n\n${HELP.config}`);
}

/** The voice list as text: one block per provider, one line per language, and a + before each downloaded Piper voice. */
function voiceListText(voices, notes) {
  const blocks = Object.entries(PROVIDERS).flatMap(([provider, label]) => {
    const own = voices.filter((voice) => voice.provider === provider);
    if (!own.length) return [];
    if (provider === 'clone') {
      return [[`${label} (${own.length})`, ...own.map((voice) => `  ${voice.id}: ${voice.speaker}, made ${String(voice.created).slice(0, 10)}`)].join('\n')];
    }
    const byLanguage = new Map();
    for (const voice of own) {
      const language = `${voice.languageName} (${voice.language})`;
      byLanguage.set(language, [...(byLanguage.get(language) ?? []), voice]);
    }
    const downloaded = own.filter((voice) => voice.downloaded).length;
    const mark = (voice) => `${downloaded && downloaded < own.length && voice.downloaded ? '+' : ''}${voice.id}`;
    const state = downloaded === own.length ? 'on this computer' : downloaded ? `${downloaded} on this computer, marked +` : 'not downloaded yet';
    return [[`${label} (${own.length} ${own.length === 1 ? 'voice' : 'voices'}, ${state})`,
      ...[...byLanguage].map(([language, group]) => `  ${language}: ${group.map(mark).join(', ')}`)].join('\n')];
  });
  return [...blocks, ...notes, ...(voices.length ? [`Hear one: ${COMMAND} voices preview <voice>\nUse one:  ${COMMAND} config set voice <voice>`]
    : [])].join('\n\n');
}

async function showVoices(options) {
  const provider = options.cloned ? 'clone' : options.provider;
  if (provider && !(provider in PROVIDERS)) throw new Error(`--provider must be one of ${Object.keys(PROVIDERS).join(', ')}.`);
  if (options.cloned && options.provider && options.provider !== 'clone') throw new Error('Use --cloned or --provider, not both.');
  if (provider === 'clone' && options.language) throw new Error('A cloned voice has no fixed language, so --language does not apply to it.');
  const { voices, notes } = await listVoices({ provider, language: options.language, downloaded: options.downloaded });
  if (!voices.length) {
    notes.push(provider === 'clone' ? `No cloned voices yet. Start one: ${COMMAND} clone my-voice` : 'No voice matches.');
  }
  report(options, { voices, notes }, voiceListText(voices, notes));
}

/** Download whatever a voice needs before it can speak. */
async function installVoice(narration, options) {
  if (narration.engine === 'kokoro') {
    const megabytes = kokoroDownloadMb(narration);
    if (megabytes) console.log(`Downloading the Kokoro model, about ${gigabytes(megabytes)} ...`);
    await ensureKokoroEnv(narration);
  } else if (narration.engine === 'piper') ensurePiperVoice(narration.piperVoice);
  else if (narration.engine === 'clone') requireDownloadConsent(narration.cloneModel, cloneDownload(narration.cloneModel), options.yes);
}

/** Play a WAV file with what the system has; returns whether it played. */
function play(file) {
  // The path travels in the environment, so no shell reads it.
  const players = {
    win32: [['powershell.exe', ['-NoProfile', '-Command', '(New-Object Media.SoundPlayer $env:DEMO_VIDEO_PREVIEW).PlaySync()']]],
    darwin: [['afplay', [file]]],
  }[process.platform] ?? [['paplay', [file]], ['aplay', ['-q', file]]];
  return players.some(([command, args]) => spawnSync(command, args,
    { stdio: 'ignore', env: { ...process.env, DEMO_VIDEO_PREVIEW: file } }).status === 0);
}

async function previewVoice(id, provider, narration, options) {
  const text = options.text ?? sampleLine(narrationLanguage(narration));
  if (!text?.trim()) throw new Error(`There is no sample line in this voice's language yet. Add --text "a sentence in ${narrationLanguage(narration)}".`);
  const file = path.resolve(options.output ?? path.join(demoVideoHome(), 'previews', `${provider}-${id.replace(/[^\p{L}\p{N}_-]+/gu, '-')}.wav`));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    await synthesize(text, file, narration);
  } catch (error) {
    throw new Error(`${id} did not speak: ${error.cause?.message ?? error.message}`, { cause: error });
  } finally {
    await disposeSynthesizer();
  }
  const played = !options['no-play'] && play(file);
  if (!played && !options['no-play']) console.log('This computer has no sound player the script can use; open the file instead.');
  report(options, { voice: id, provider, text, file, played }, `Preview of ${id}: ${file}\nUse it by default: ${COMMAND} config set voice ${id}`);
}

async function voices(options, [action, ...args], argv) {
  if (!action) return showVoices(options);
  if (!['get', 'preview'].includes(action)) throw new Error(`Use voices, voices get, or voices preview.\n\n${HELP.voices}`);
  const id = onlyArgument(args, `voices ${action} needs one voice name. List them with: ${COMMAND} voices`);
  const { provider, config: chosen } = resolveVoice(id, options.provider);
  if (runInRuntime(argv)) return undefined;
  // Speed, precision, and processor come from the user's defaults, so a preview sounds like the next video.
  const narration = { ...withUserDefaults(chosen), fallbackEngine: null,
    ...(options.precision ? { kokoroPrecision: options.precision } : {}), ...(options.language ? { cloneLanguage: options.language, ccgenLanguage: options.language } : {}) };
  await installVoice(narration, options);
  if (action === 'preview') return previewVoice(id, provider, narration, options);
  return report(options, { voice: id, provider, ready: true }, `${id} (${PROVIDERS[provider]}) is ready.`);
}

async function clone(options, positionals, argv) {
  const name = onlyArgument(positionals, `Give the voice a name, for example: ${COMMAND} clone my-voice`);
  if (runInRuntime(argv)) return;
  const step = await guideClone(name, options, COMMAND);
  report(options, step, [step.done ? step.title : `Step ${step.step} of ${step.of}: ${step.title}`, '',
    ...step.tell.map((line) => `  ${line}`), ...(step.read ? ['', 'Read aloud:', '', step.read] : []),
    ...(step.transcript ? ['', `Transcript: ${step.transcript}`] : []), '', `${step.done ? 'Use it by default' : 'Next'}: ${step.next}`].join('\n'));
}

const COMMANDS = {
  setup: { run: setup, options: { plan: flag, basic: flag, 'check-model': value } },
  status: { run: status, options: {} },
  config: { run: config, options: {}, positionals: true },
  voices: { run: voices, positionals: true, options: { provider: value, language: value, downloaded: flag, cloned: flag, precision: value,
    text: value, output: value, 'no-play': flag, yes: flag } },
  clone: { run: clone, positionals: true, options: { speaker: value, record: value, reference: value, consent: value, create: flag,
    transcript: value, yes: flag, rights: value, evidence: value, model: value, seconds: value, device: value, 'no-watermark': flag } },
};

async function main(argv) {
  const [name, ...rest] = argv;
  if (!name || ['help', '--help', '-h'].includes(name)) {
    console.log(HELP.studio);
    return;
  }
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : null;
  if (!command) throw new Error(`"${name}" is not a command.\n\n${HELP.studio}`);
  let parsed;
  try {
    parsed = parseArgs({ args: rest, options: { ...COMMON, ...command.options }, allowPositionals: Boolean(command.positionals) });
  } catch (error) {
    throw new Error(`${error.message.split('. ')[0]}. See: studio.mjs ${name} --help`, { cause: error });
  }
  if (parsed.values.help) {
    console.log(HELP[name]);
    return;
  }
  // Only the result belongs on stdout when a program reads it.
  if (parsed.values.json) console.log = console.error;
  await command.run(parsed.values, parsed.positionals, argv);
}

// A reader such as `head` may close the pipe before the whole list is written; that is not a failure.
process.stdout.on('error', (error) => {
  if (error.code !== 'EPIPE') throw error;
  process.exit();
});

try {
  await main(process.argv.slice(2));
} catch (error) {
  if (process.argv.includes('--json')) process.stdout.write(`${JSON.stringify({ error: error.message, log: error.log }, null, 2)}\n`);
  else if (!error.shown) console.error(`${error.message}${error.log ? `\nFull output: ${error.log}` : ''}`);
  process.exitCode = 1;
}
