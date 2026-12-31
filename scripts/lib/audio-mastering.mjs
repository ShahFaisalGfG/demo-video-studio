import { execFileSync } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';

export const DEFAULT_MASTERING_FILTER = [
  'highpass=f=70',
  'lowpass=f=11500',
  'acompressor=threshold=0.125:ratio=3:attack=15:release=180:makeup=1.8',
  'loudnorm=I=-18:LRA=7:TP=-2',
  'alimiter=limit=0.95',
].join(',');

// A definition can come from anyone, and some FFmpeg filters write files. Only these reach the command line.
const MASTERING_FILTERS = new Set(['acompressor', 'acontrast', 'adeclick', 'adeclip', 'aecho', 'aexciter', 'afade', 'afftdn', 'aformat',
  'agate', 'alimiter', 'anequalizer', 'anlmdn', 'anull', 'aresample', 'asubboost', 'bandpass', 'bandreject', 'bass', 'compand',
  'crystalizer', 'deesser', 'dynaudnorm', 'equalizer', 'highpass', 'highshelf', 'loudnorm', 'lowpass', 'lowshelf', 'mcompand',
  'speechnorm', 'treble', 'volume']);

/** Check a definition's audioMasteringFilter: known audio filters, comma-separated, whose options name no file. */
export function checkMasteringFilter(filter) {
  if (typeof filter !== 'string' || !filter.trim()) throw new Error('audioMasteringFilter must be a list of FFmpeg audio filters.');
  if (/[\\/;[\]'"]|file/i.test(filter)) throw new Error('audioMasteringFilter cannot name files, use quotes, or join several inputs.');
  for (const part of filter.split(',')) {
    const [, name, options] = /^\s*(\w+)(?:=(.*))?$/.exec(part) ?? [];
    if (!MASTERING_FILTERS.has(name)) {
      throw new Error(`audioMasteringFilter cannot use "${name ?? part.trim()}". Allowed filters: ${[...MASTERING_FILTERS].join(', ')}.`);
    }
    // Its last positional option is a file it writes, so every option must say what it is.
    if (name === 'loudnorm' && options?.split(':').some((option) => !option.includes('='))) {
      throw new Error('audioMasteringFilter needs named loudnorm options, such as loudnorm=I=-18:TP=-2.');
    }
  }
  return filter;
}

export function masterAudio(input, output, sampleRate, config = {}) {
  const filter = config.audioMasteringFilter === undefined ? DEFAULT_MASTERING_FILTER : checkMasteringFilter(config.audioMasteringFilter);
  execFileSync(ffmpegPath, [
    '-i', input,
    '-af', filter,
    '-ar', String(sampleRate), '-ac', '1', '-c:a', 'pcm_s16le',
    '-y', output,
  ], { stdio: 'ignore' });
  return output;
}
