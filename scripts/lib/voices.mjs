// Every voice the skill can narrate with, in one list: Kokoro's 54, the online Piper catalog, TinyTTS, and the user's
// own cloned voices. The voices of CC-Gen-Ultimate join them when the app is installed.

import fs from 'node:fs';
import path from 'node:path';
import { ccgenVoices, findCcgenVoice, usableCcgenVoice } from './ccgen-env.mjs';
import { listVoiceProfiles, resolveCloneModel } from './clone-env.mjs';
import { DEFAULT_KOKORO_VOICE, KOKORO_MODELS, KOKORO_VOICES, KOKORO_VOICE_FILE, kokoroModelAsset, kokoroModelDir,
  kokoroModelsPresent } from './kokoro-env.mjs';
import { dependenciesInstalled } from './npm-env.mjs';
import { DEFAULT_ENGINE, DEFAULT_PIPER_VOICE, piperVoiceDir, piperVoicePresent } from './synthesize.mjs';
import { PIPER_VOICE_PATTERN } from './user-config.mjs';

const PIPER_CATALOG_URL = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/voices.json';
const CATALOG_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const CATALOG_TIMEOUT_MS = 15_000;

/** Engine names as the user sees them. */
export const PROVIDERS = { kokoro: 'Kokoro', piper: 'Piper', 'tiny-tts': 'TinyTTS', clone: 'Cloned voices', ccgen: 'CC-Gen-Ultimate' };
const KOKORO_LANGUAGES = {
  a: ['en-US', 'English'], b: ['en-GB', 'English'], e: ['es', 'Spanish'], f: ['fr', 'French'], h: ['hi', 'Hindi'],
  i: ['it', 'Italian'], j: ['ja', 'Japanese'], p: ['pt-BR', 'Portuguese'], z: ['zh', 'Chinese'],
};
const SAMPLE_LINES = {
  en: 'Hello. This is how I sound when I narrate your next video.',
  de: 'Hallo. So klinge ich, wenn ich dein nächstes Video spreche.',
  es: 'Hola. Así sueno cuando narro tu próximo vídeo.',
  fr: 'Bonjour. Voici ma voix pour raconter votre prochaine vidéo.',
  hi: 'नमस्ते। आपके अगले वीडियो में मेरी आवाज़ ऐसी सुनाई देगी।',
  it: 'Ciao. Ecco come suono quando racconto il tuo prossimo video.',
  ja: 'こんにちは。次の動画では、この声でお話しします。',
  nl: 'Hallo. Zo klink ik als ik je volgende video inspreek.',
  pl: 'Cześć. Tak brzmię, gdy opowiadam twój następny film.',
  pt: 'Olá. É assim que eu falo quando narro o seu próximo vídeo.',
  ru: 'Здравствуйте. Так я звучу, когда озвучиваю ваше следующее видео.',
  tr: 'Merhaba. Bir sonraki videonu anlatırken sesim böyle.',
  ur: 'السلام علیکم۔ آپ کی اگلی ویڈیو میں میری آواز ایسی ہوگی۔',
  zh: '你好。这就是我为你的下一个视频配音的声音。',
};

/** The two-letter language a narrationConfig speaks, as speech recognition expects it. */
export function narrationLanguage(config = {}) {
  const engine = config.engine ?? DEFAULT_ENGINE;
  if (engine === 'kokoro') {
    return (config.kokoroLang ?? KOKORO_LANGUAGES[(config.kokoroVoice ?? DEFAULT_KOKORO_VOICE)[0]]?.[0] ?? 'en')
      .replace(/^cmn/, 'zh').split('-')[0].toLowerCase();
  }
  if (engine === 'piper') {
    return /^([a-z]{2,3})_/.exec(config.piperModel ? path.basename(config.piperModel) : config.piperVoice ?? DEFAULT_PIPER_VOICE)?.[1] ?? 'en';
  }
  if (engine === 'ccgen') return config.ccgenLanguage ?? findCcgenVoice(config.ccgenVoice)?.language ?? 'en';
  return engine === 'clone' ? config.cloneLanguage ?? 'en' : 'en';
}

/** A sample line in a language, or null when the skill has none for it. */
export function sampleLine(language) {
  return SAMPLE_LINES[language.split(/[-_]/)[0].toLowerCase()] ?? null;
}

function kokoroVoices() {
  const downloaded = Object.keys(KOKORO_MODELS).some((kokoroPrecision) => kokoroModelsPresent({ kokoroPrecision }));
  return KOKORO_VOICES.map((id) => {
    const [language, languageName] = KOKORO_LANGUAGES[id[0]];
    return { id, provider: 'kokoro', language, languageName, gender: id[1] === 'f' ? 'female' : 'male', downloaded };
  });
}

function catalogFile() {
  return path.join(piperVoiceDir(), 'piper-catalog.json');
}

function savedCatalog() {
  try {
    return JSON.parse(fs.readFileSync(catalogFile(), 'utf8'));
  } catch {
    return null; // Never fetched, or cut short: it is fetched again.
  }
}

/** Reduce the published catalog to what the list shows, dropping entries that do not follow Piper's naming. */
function readCatalog(published) {
  return Object.values(published).filter((voice) => PIPER_VOICE_PATTERN.test(voice.key)).map((voice) => ({
    id: voice.key, language: voice.language.code.replace('_', '-'), languageName: voice.language.name_english,
    sizeMb: Math.round(Object.values(voice.files).reduce((sum, file) => sum + file.size_bytes, 0) / 1e6),
  }));
}

/** The Piper catalog, fetched at most once a day. Offline, the last saved copy serves; `note` says so. */
async function piperCatalog(url) {
  const saved = savedCatalog();
  if (saved && Date.now() - fs.statSync(catalogFile()).mtimeMs < CATALOG_MAX_AGE_MS) return { voices: saved, note: null };
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const voices = readCatalog(await response.json());
    fs.mkdirSync(piperVoiceDir(), { recursive: true });
    fs.writeFileSync(catalogFile(), JSON.stringify(voices));
    return { voices, note: null };
  } catch (error) {
    const reason = error.name === 'TimeoutError' ? 'no answer' : error.cause?.code ?? error.message;
    return { voices: saved ?? [], note: `The Piper catalog could not be read (${reason}); showing ${saved ? 'the last saved catalog'
      : 'only the Piper voices on this computer'}.` };
  }
}

/** Piper voice files in the voice folder, including any the catalog does not list. */
function downloadedPiperVoices() {
  if (!fs.existsSync(piperVoiceDir())) return [];
  return fs.readdirSync(piperVoiceDir()).filter((name) => name.endsWith('.onnx')).map((name) => name.slice(0, -5))
    .filter((id) => PIPER_VOICE_PATTERN.test(id) && piperVoicePresent(id));
}

async function piperVoices({ downloadedOnly, catalogUrl }) {
  const present = new Set(downloadedPiperVoices());
  const { voices, note } = downloadedOnly ? { voices: savedCatalog() ?? [], note: null } : await piperCatalog(catalogUrl);
  const known = new Set(voices.map((voice) => voice.id));
  const uncatalogued = [...present].filter((id) => !known.has(id)).map((id) => {
    const language = id.split('-')[0].replace('_', '-');
    return { id, language, languageName: new Intl.DisplayNames(['en'], { type: 'language' }).of(language.split('-')[0]) };
  });
  return { note, voices: [...voices, ...uncatalogued].map((voice) => ({ ...voice, provider: 'piper', downloaded: present.has(voice.id) }))
    .sort((left, right) => left.id.localeCompare(right.id)) };
}

function tinyVoices() {
  return ['MALE', 'FEMALE'].map((id) => ({ id, provider: 'tiny-tts', language: 'en-US', languageName: 'English',
    gender: id.toLowerCase(), downloaded: dependenciesInstalled() }));
}

function clonedVoices() {
  return listVoiceProfiles().map(({ name, ...profile }) => ({ id: name, provider: 'clone', language: null, languageName: null,
    downloaded: true, ...profile }));
}

/** CC-Gen-Ultimate's voices that can narrate: the user's own with consent, and its ready-made ones when they are asked for. */
function appVoices(withStock) {
  try {
    const { saved = [], stock = [] } = ccgenVoices() ?? {};
    const names = new Intl.DisplayNames(['en'], { type: 'language' });
    const row = (id, voice, downloaded) => ({ id, provider: 'ccgen', language: voice.language, languageName: names.of(voice.language), downloaded });
    return { note: null, voices: [...saved.filter((voice) => voice.consent === true).map((voice) => row(voice.name, voice, true)),
      ...(withStock ? stock.map((voice) => row(voice.key, voice, false)) : [])] };
  } catch (error) {
    return { voices: [], note: error.message };
  }
}

/** Whether a voice speaks a requested language, given as a code ("es", "en-GB") or an English name ("spanish"). */
function speaks(voice, wanted) {
  if (!voice.language) return false; // A cloned voice's languages depend on its engine.
  const code = voice.language.toLowerCase();
  const request = wanted.toLowerCase().replace('_', '-');
  return code === request || code.split('-')[0] === request || voice.languageName.toLowerCase() === request;
}

/**
 * List voices as { voices, notes }. `provider` keeps one engine, `language` one language, and `downloaded` only the
 * voices that speak without downloading anything, which also keeps the list off the network.
 */
export async function listVoices({ provider, language, downloaded = false, catalogUrl = PIPER_CATALOG_URL } = {}) {
  const wants = (name) => !provider || provider === name;
  const piper = wants('piper') ? await piperVoices({ downloadedOnly: downloaded, catalogUrl }) : { voices: [], note: null };
  const app = wants('ccgen') ? appVoices(provider === 'ccgen') : { voices: [], note: null };
  const voices = [...(wants('kokoro') ? kokoroVoices() : []), ...piper.voices, ...(wants('tiny-tts') ? tinyVoices() : []),
    ...(wants('clone') ? clonedVoices() : []), ...app.voices]
    .filter((voice) => (!language || speaks(voice, language)) && (!downloaded || voice.downloaded));
  return { voices, notes: [piper.note, app.note].filter(Boolean) };
}

/**
 * Find a voice by name and return its provider and the narrationConfig that selects it. Kokoro and Piper names have
 * fixed forms and win over a cloned voice of the same name, which `provider` can still select.
 */
export function resolveVoice(id, provider) {
  const cloned = () => listVoiceProfiles().find((profile) => profile.name === id);
  const choices = {
    kokoro: () => KOKORO_VOICES.includes(id) && { engine: 'kokoro', kokoroVoice: id },
    piper: () => PIPER_VOICE_PATTERN.test(id) && { engine: 'piper', piperVoice: id },
    'tiny-tts': () => ['MALE', 'FEMALE'].includes(id) && { engine: 'tiny-tts', speaker: id },
    clone: () => cloned() && { engine: 'clone', cloneVoice: id, cloneModel: cloned().model ?? resolveCloneModel() },
    ccgen: () => findCcgenVoice(id) && { engine: 'ccgen', ccgenVoice: usableCcgenVoice(id).own ? usableCcgenVoice(id).name : id },
  };
  for (const name of provider ? [provider] : Object.keys(choices)) {
    const config = choices[name]();
    if (config) return { id, provider: name, config };
  }
  throw new Error(`No ${provider ? `${PROVIDERS[provider]} ` : ''}voice is named "${id}". List them with: studio.mjs voices`);
}

/** Approximate download, in megabytes, before Kokoro can speak at a precision. */
export function kokoroDownloadMb(config = {}) {
  if (kokoroModelsPresent(config)) return 0;
  const present = (asset) => fs.existsSync(path.join(kokoroModelDir(), asset.file))
    && fs.statSync(path.join(kokoroModelDir(), asset.file)).size === asset.bytes;
  return Math.round([kokoroModelAsset(config), KOKORO_VOICE_FILE].filter((asset) => !present(asset)).reduce((sum, asset) => sum + asset.bytes, 0) / 1e6);
}
