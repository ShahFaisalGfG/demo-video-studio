import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import ffmpegPath from 'ffmpeg-static';
import { ensureDesktopEnv } from './desktop-venv.mjs';

function captureArgs(capture) {
  const fps = String(capture.fps ?? 30);
  if (process.platform === 'win32') {
    const region = capture.videoSize
      ? ['-offset_x', String(capture.offsetX ?? 0), '-offset_y', String(capture.offsetY ?? 0),
        '-video_size', capture.videoSize]
      : [];
    return ['-f', 'gdigrab', '-framerate', fps, '-draw_mouse', '1', ...region, '-i', capture.input ?? 'desktop'];
  }
  if (process.platform === 'darwin') {
    if (!capture.input) throw new Error('macOS desktop capture requires capture.input, such as "1:none".');
    return ['-f', 'avfoundation', '-framerate', fps, '-capture_cursor', '1', '-i', String(capture.input)];
  }
  if (process.platform === 'linux') {
    if (!capture.videoSize) throw new Error('Linux X11 capture requires capture.videoSize, such as "1920x1080".');
    const display = capture.input ?? process.env.DISPLAY;
    if (!display) throw new Error('Linux X11 capture requires capture.input or the DISPLAY environment variable.');
    return ['-f', 'x11grab', '-framerate', fps, '-video_size', capture.videoSize,
      '-draw_mouse', '1', '-i', `${display}+${capture.offsetX ?? 0},${capture.offsetY ?? 0}`];
  }
  throw new Error(`Native desktop capture is unsupported on ${process.platform}.`);
}

/** Play the steps. The runner stops by itself when its input closes, so it never acts on after this process has ended. */
function playSteps(python, runner, definitionPath) {
  const child = spawn(python, ['-I', runner, definitionPath, '--stop-with-parent'], { stdio: ['pipe', 'inherit', 'inherit'] });
  child.stdin.on('error', () => {});
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`The desktop steps stopped with code ${code}.`))));
  });
  return { done, stop: () => child.stdin.end() };
}

export async function recordDesktop(definitionPath, outputPath) {
  const definition = JSON.parse(fs.readFileSync(definitionPath, 'utf8'));
  const rootCapture = definition.capture ?? {};
  const capture = { ...rootCapture, ...(rootCapture.platforms?.[process.platform] ?? {}) };
  if (capture.type !== 'desktop') throw new Error('Desktop definitions require capture.type="desktop".');
  const python = ensureDesktopEnv();
  const runner = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'desktop-runner.py');
  execFileSync(python, ['-I', runner, definitionPath, '--validate'], { stdio: 'inherit' });
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const args = [
    '-hide_banner', '-loglevel', 'warning', ...captureArgs(capture),
    '-c:v', 'libx264', '-preset', capture.preset ?? 'ultrafast', '-crf', String(capture.crf ?? 18),
    '-pix_fmt', 'yuv420p', '-an', '-y', outputPath,
  ];
  const recorder = spawn(ffmpegPath, args, { stdio: ['pipe', 'ignore', 'pipe'] });
  let errorOutput = '';
  recorder.stderr.on('data', (chunk) => { errorOutput = (errorOutput + chunk).slice(-4000); });
  // FFmpeg can end at any moment, for example when the screen is locked. The pipe then closes too, and `ended` says why.
  recorder.stdin.on('error', () => {});
  const ended = new Promise((resolve) => {
    recorder.once('error', (error) => resolve(error.message));
    recorder.once('close', (code) => resolve(code === 0 ? null : `FFmpeg exited with code ${code}. ${errorOutput.trim()}`.trim()));
  });
  const whileRecording = (work) => Promise.race([work,
    ended.then((problem) => { throw new Error(`The desktop capture stopped early. ${problem ?? errorOutput}`.trim()); })]);
  const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
  let steps = null;
  try {
    await whileRecording(pause(capture.startDelayMs ?? 900));
    steps = playSteps(python, runner, definitionPath);
    await whileRecording(steps.done);
    await whileRecording(pause(capture.endDelayMs ?? 700));
  } finally {
    steps?.stop();
    recorder.stdin.end('q\n');
    await ended;
  }
  const problem = await ended;
  if (problem) throw new Error(problem);
  if (!fs.existsSync(outputPath) || fs.statSync(outputPath).size < 1024) {
    throw new Error('Desktop recorder produced no usable video.');
  }
  return { video: outputPath };
}
