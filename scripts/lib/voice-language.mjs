// The language a narration is spoken in, from the voice it uses.

import path from 'node:path';
import { findCcgenVoice } from './ccgen-env.mjs';
import { DEFAULT_KOKORO_VOICE } from './kokoro-env.mjs';
import { DEFAULT_ENGINE, DEFAULT_PIPER_VOICE } from './synthesize.mjs';

/** Kokoro's languages by the first letter of a voice name. */
export const KOKORO_LANGUAGES = {
  a: ['en-US', 'English'], b: ['en-GB', 'English'], e: ['es', 'Spanish'], f: ['fr', 'French'], h: ['hi', 'Hindi'],
  i: ['it', 'Italian'], j: ['ja', 'Japanese'], p: ['pt-BR', 'Portuguese'], z: ['zh', 'Chinese'],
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
