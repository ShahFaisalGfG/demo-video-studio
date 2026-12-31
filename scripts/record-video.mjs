import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';
import { browsersDir, demoVideoHome } from './lib/npm-env.mjs';
import { colorArgs, selectEncoder } from './lib/encoder.mjs';
import { takeBaseUrl } from './lib/base-url.mjs';
import { throughPartial } from './lib/media-files.mjs';

process.env.PLAYWRIGHT_BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH ?? browsersDir(demoVideoHome());
const { recordDefinition } = await import('./lib/recorder-adapter.mjs');
const { ensureAuthState } = await import('./lib/auth-refresh.mjs');

const { isFilm } = await import('./lib/film-capture.mjs');
const { readDefinition } = await import('./lib/presets.mjs');

takeBaseUrl();
const [definitionPath, outputDir = './demo/output'] = process.argv.slice(2);
if (!definitionPath) {
  console.error('Usage: node record-video.mjs <recording.json> [output-directory] [--base-url <url>]');
  process.exit(1);
}

const definition = readDefinition(definitionPath);
if (isFilm(definition)) {
  console.error('[record-video] this definition uses film mode. Run: node film.mjs render ' + definitionPath);
  process.exit(1);
}
await ensureAuthState(definition);
const result = await recordDefinition(path.resolve(definitionPath), { outputDir: path.resolve(outputDir) });
let video = result.video;
if (video.endsWith('.mkv')) {
  // A sharp capture is a near-lossless intermediate; the silent walkthrough is its one final encode.
  const encoder = selectEncoder(definition.quality?.encoder ?? 'auto');
  const output = video.replace(/-capture\.mkv$/, '.mp4');
  await throughPartial(output, (partial) => execFileSync(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-i', video,
    ...encoder.args, '-pix_fmt', 'yuv420p', ...colorArgs(video), '-an', '-movflags', '+faststart', partial], { stdio: 'inherit' }));
  fs.rmSync(video, { force: true });
  video = output;
}
console.log(`[record-video] ${video}`);
