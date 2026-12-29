import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';
import { browsersDir, demoVideoHome } from './lib/npm-env.mjs';
import { selectEncoder } from './lib/encoder.mjs';
import { takeBaseUrl } from './lib/base-url.mjs';

process.env.PLAYWRIGHT_BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH ?? browsersDir(demoVideoHome());
const { recordDefinition } = await import('./lib/recorder-adapter.mjs');

const { isFilm } = await import('./lib/film-capture.mjs');
const { readDefinition } = await import('./lib/presets.mjs');

takeBaseUrl();
const [definitionPath, outputDir = './demo/output'] = process.argv.slice(2);
if (!definitionPath) {
  console.error('Usage: node record-video.mjs <recording.json> [output-directory] [--base-url <url>]');
  process.exit(1);
}

if (isFilm(readDefinition(definitionPath))) {
  console.error('[record-video] this definition uses film mode. Run: node film.mjs render ' + definitionPath);
  process.exit(1);
}
const result = await recordDefinition(path.resolve(definitionPath), { outputDir: path.resolve(outputDir) });
let video = result.video;
if (video.endsWith('.mkv')) {
  // A sharp capture is a near-lossless intermediate; the silent walkthrough is its one final encode.
  const definition = readDefinition(definitionPath);
  const encoder = selectEncoder(definition.quality?.encoder ?? 'auto');
  const output = video.replace(/-capture\.mkv$/, '.mp4');
  execFileSync(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-i', video, ...encoder.args, '-pix_fmt', 'yuv420p',
    '-an', '-movflags', '+faststart', output], { stdio: 'inherit' });
  fs.rmSync(video, { force: true });
  video = output;
}
console.log(`[record-video] ${video}`);
