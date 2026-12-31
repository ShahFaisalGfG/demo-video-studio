// Checks of the tools that change finished videos and captions: patches, faster pauses, merging, delivery, and captions in
// scripts without spaces. Part of the release test, and runs alone with: node media-test.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ffmpeg from 'ffmpeg-static';
import ffprobe from 'ffprobe-static';
import { checkMasteringFilter } from './lib/audio-mastering.mjs';
import { formatAss, formatSrt, parseSrt } from './lib/captions.mjs';
import { editTimeline, retimeChapters } from './lib/edit-timeline.mjs';
import { partialPath, throughPartial } from './lib/media-files.mjs';
import { systemPython } from './lib/python-venv.mjs';
import { columns, joinWords, splitWords, wrapUnspaced } from './lib/text-words.mjs';
import { locatorText, resolveVars } from './lib/variables.mjs';
import { alignWords, groupCaptions } from './lib/word-timings.mjs';

const scripts = path.dirname(fileURLToPath(import.meta.url));
const CHINESE = '打开工作区，然后选择「联系人」。查看结果！';

/** Run FFmpeg and return what it writes to its output. */
const make = (...args) => execFileSync(ffmpeg, ['-v', 'error', '-y', ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });
const probe = (file, stream, entry) => execFileSync(ffprobe.path, ['-v', 'error', '-select_streams', stream, ...(entry === 'nb_read_packets' ? ['-count_packets'] : []),
  '-show_entries', `stream=${entry}`, '-of', 'csv=p=0', file], { encoding: 'utf8' }).trim();
const frames = (file) => Number(probe(file, 'v:0', 'nb_read_packets'));

function runScript(folder, name, ...args) {
  return execFileSync(process.execPath, [path.join(scripts, name), ...args], { cwd: folder, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 180_000 });
}

function testVariables() {
  Object.assign(process.env, { DEMO_PLACE: 'here', MEDIA_TEST_TOKEN: 'hidden', MEDIA_TEST_USER: 'someone' });
  assert.equal(resolveVars('It costs $5 or $USD in ${DEMO_PLACE}, $DEMO_PLACE.'), 'It costs $5 or $USD in here, here.');
  assert.equal(resolveVars('${MEDIA_TEST_USER}'), 'someone');
  assert.equal(resolveVars('Write $${NAME} in the file.'), 'Write ${NAME} in the file.');
  assert.throws(() => resolveVars('${MEDIA_TEST_MISSING}'), /MEDIA_TEST_MISSING is not set/);
  assert.throws(() => resolveVars('https://example.com/?key=${MEDIA_TEST_TOKEN}'), /looks like a key/);
  process.env.DEMO_VIDEO_VARIABLES = 'OTHER, MEDIA_TEST_TOKEN';
  assert.equal(resolveVars('${MEDIA_TEST_TOKEN}'), 'hidden');
  for (const name of ['DEMO_PLACE', 'MEDIA_TEST_TOKEN', 'MEDIA_TEST_USER', 'DEMO_VIDEO_VARIABLES']) delete process.env[name];
  assert.equal(locatorText('iframe >>> #save'), 'iframe >> internal:control=enter-frame >> #save');
}

/** A definition can come from someone else, and some FFmpeg filters write files. */
function testMasteringFilter() {
  const wanted = 'highpass=f=80,acompressor=threshold=-18dB:ratio=3,loudnorm=I=-16:TP=-1.5';
  assert.equal(checkMasteringFilter(wanted), wanted);
  for (const [filter, reason] of [['ametadata=print:file=a.txt', /cannot name files/], ['amovie=a.wav', /cannot use "amovie"/],
    ['volume=1;[a]anull', /cannot name files/], ['loudnorm=-16:11:-1:0:0:0:0:0:0:1:0:json:x', /needs named loudnorm options/], ['', /must be a list/]]) {
    assert.throws(() => checkMasteringFilter(filter), reason, filter);
  }
}

function testWords() {
  for (const text of ['Open the workspace.', CHINESE, '我用Python写代码', 'เปิดหน้าต่าง แล้วเลือกรายชื่อ', '설정을 엽니다', 'افتح الإعدادات']) {
    assert.equal(joinWords(splitWords(text)), text, 'splitting and joining keeps the wording');
  }
  assert.ok(splitWords(CHINESE).length > 5 && splitWords(CHINESE).every((word) => !/^[，。！」]/.test(word)), 'marks stay with their word');
  assert.equal(columns('打开 ab'), 7);
  const wrapped = wrapUnspaced(CHINESE, 16).split('\n');
  assert.ok(wrapped.length > 2 && wrapped.every((line) => columns(line) <= 18));
  const [first, ...others] = alignWords(CHINESE, [{ text: CHINESE, start: 1, end: 4 }]);
  assert.ok(first.start === 1 && others.length > 4 && others.at(-1).end === 4, 'one timed sentence gives a time to every word');
  assert.ok(groupCaptions([first, ...others], { maxLineChars: 10 }).every((cue) => cue.text.split('\n').every((line) => columns(line) <= 14)));

  const cue = { start: 0, end: 2, text: CHINESE.repeat(3) };
  assert.ok(formatAss([cue], 1080, 1920).split('\n').filter((line) => line.startsWith('Dialogue'))[0].split('\\N').length > 3, 'a long line without spaces is broken');
  const highlighted = formatAss([{ ...cue, text: CHINESE }], 1080, 1920, { preset: 'creator' });
  assert.ok(highlighted.split('\n').filter((line) => line.startsWith('Dialogue')).length > 5, 'each word is highlighted by itself');
  assert.ok(formatAss([{ start: 0, end: 1, text: 'Set the <title> <i>now</i>' }], 640, 360).endsWith('Set the <title> now\n'), 'only caption markup is removed');
}

function testChapters() {
  const chapters = [{ title: 'Start', start: 0 }, { title: 'Gone', start: 5 }, { title: 'Next', start: 7 }, { title: 'End', start: 12 }];
  assert.deepEqual(retimeChapters(chapters, editTimeline(20, [[0, 2], [4.5, 7]])).map(({ title, start }) => [title, Number(start.toFixed(3))]),
    [['Start', 0], ['Next', 2.5], ['End', 7.5]], 'a chapter moves to the end of a cut, and one that was cut away is left out');
}

/** A sound that is loud at the given times, one beep of 200 ms each, to find them again in a finished video. */
function beeps(times, seconds, file) {
  const on = times.map((time) => `between(t,${time.toFixed(4)},${(time + 0.2).toFixed(4)})`).join('+');
  make('-f', 'lavfi', '-i', `aevalsrc='0.6*sin(2*PI*900*t)*min(1,${on})':s=48000:d=${seconds}`, file);
}

/** When each beep of a video starts, in seconds. */
function heard(file) {
  const raw = execFileSync(ffmpeg, ['-v', 'error', '-i', file, '-ac', '1', '-ar', '8000', '-f', 's16le', '-'], { maxBuffer: 1 << 28 });
  const sound = new Int16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length - (raw.length % 2)));
  const starts = [];
  let quietFrom = -1000;
  for (let index = 0; index < sound.length; index += 1) {
    if (Math.abs(sound[index]) < 3000) continue;
    if (index - quietFrom > 800) starts.push(index / 8000);
    quietFrom = index;
  }
  return starts;
}

function testCompacting(root) {
  const cues = Array.from({ length: 24 }, (_, index) => ({ start: Number((0.517 + index * 2.031).toFixed(3)), text: `Line ${index + 1}` }))
    .map((cue) => ({ ...cue, end: Number((cue.start + 0.613).toFixed(3)) }));
  const sound = path.join(root, 'beeps.wav');
  beeps(cues.map((cue) => cue.start), 50, sound);
  const video = path.join(root, 'spoken.mp4');
  make('-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30000/1001:duration=50', '-i', sound, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', video);
  const captions = path.join(root, 'spoken.srt');
  fs.writeFileSync(captions, formatSrt(cues));
  runScript(root, 'compact-silence.mjs', video, captions, 'short.mp4', 'short.srt', '--silence-speed', '4', '--minimum-gap-ms', '300', '--encoder', 'libx264');
  const moved = parseSrt(fs.readFileSync(path.join(root, 'short.srt'), 'utf8'));
  const found = heard(path.join(root, 'short.mp4'));
  assert.equal(found.length, cues.length);
  const off = moved.map((cue, index) => Math.abs(cue.start - found[index]));
  assert.ok(Math.max(...off) < 0.05, `captions stay on the voice through every pause, off by ${Math.max(...off).toFixed(3)} s`);
  assert.ok(Number(probe(path.join(root, 'short.mp4'), 'v:0', 'duration')) < 30);
  const before = fs.readFileSync(captions);
  assert.throws(() => runScript(root, 'compact-silence.mjs', video, captions, 'other.mp4', captions), /one of the files this command reads/);
  assert.ok(fs.readFileSync(captions).equals(before), 'the captions it reads are never written over');
}

function testPatching(root) {
  const source = path.join(root, 'b-frames.mp4');
  make('-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '9.5', '-c:v', 'libx264', '-bf', '3',
    '-g', '45', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-metadata', 'comment=Narration: synthetic voice test', source);
  make('-f', 'lavfi', '-i', 'color=c=red:size=180x100', '-frames:v', '1', '-update', '1', path.join(root, 'red.png'));
  fs.writeFileSync(path.join(root, 'patches.json'), JSON.stringify([{ image: 'red.png', start: 2, end: 2.5, x: 20, y: 20 }, { image: 'red.png', start: 6.1, end: 6.4, x: 200, y: 90 }]));
  const patched = path.join(root, 'patched.mp4');
  runScript(root, 'patch-video-gop.mjs', source, 'patches.json', patched, 'libx264');
  assert.equal(frames(patched), frames(source));
  const sound = (file) => make('-i', file, '-map', '0:a:0', '-c', 'copy', '-f', 'hash', '-');
  assert.equal(sound(patched), sound(source), 'the sound is the original one, whole');
  const pictures = (file) => make('-i', file, '-map', '0:v:0', '-f', 'framemd5', '-').split('\n').filter((line) => line && !line.startsWith('#')).map((line) => line.split(',').at(-1).trim());
  const [was, is] = [pictures(source), pictures(patched)];
  const changed = is.flatMap((hash, index) => (hash === was[index] ? [] : [index]));
  assert.ok(changed.length && changed.every((index) => (index >= 45 && index < 90) || (index >= 180 && index < 225)), 'pictures outside the touched groups stay as they were, in place');
  const color = execFileSync(ffmpeg, ['-v', 'error', '-ss', '2.2', '-i', patched, '-frames:v', '1', '-vf', 'crop=8:8:60:60', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  assert.ok(color[0] > 200 && color[1] < 60, 'the overlay is there');
  assert.match(execFileSync(ffprobe.path, ['-v', 'error', '-show_entries', 'format_tags=comment', '-of', 'csv=p=0', patched], { encoding: 'utf8' }), /synthetic voice/);
}

function testMerging(root) {
  const part = (name, rate) => make('-f', 'lavfi', '-i', `testsrc2=size=320x180:rate=${rate}`, '-f', 'lavfi', '-i', 'sine=sample_rate=48000', '-t', '2',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(root, name));
  part('one.mp4', 30);
  part('two.mp4', 30);
  part('fast.mp4', 60);
  const size = fs.statSync(path.join(root, 'one.mp4')).size;
  assert.throws(() => runScript(root, 'merge-videos.mjs', 'one.mp4', 'one.mp4', 'two.mp4'), /one of the files this command reads/);
  assert.equal(fs.statSync(path.join(root, 'one.mp4')).size, size);
  assert.throws(() => runScript(root, 'merge-videos.mjs', 'joined.mp4', 'one.mp4', 'fast.mp4'), /frame rate/);
  assert.ok(!fs.existsSync(path.join(root, 'joined.mp4')));
  runScript(root, 'merge-videos.mjs', path.join('new folder', 'joined.mp4'), 'one.mp4', 'two.mp4');
  assert.equal(frames(path.join(root, 'new folder', 'joined.mp4')), 120);
}

function testDelivery(root) {
  make('-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30', '-t', '4', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path.join(root, 'mute.mp4'));
  make('-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000', '-t', '9', path.join(root, 'tune.wav'));
  fs.writeFileSync(path.join(root, 'mute.json'), JSON.stringify({ source: 'mute.mp4', outputPrefix: 'mute-out', music: { file: 'tune.wav', license: 'test tone' } }));
  runScript(root, 'deliver-video.mjs', 'mute.json');
  assert.equal(probe(path.join(root, 'mute-out.mp4'), 'a:0', 'codec_name'), 'aac', 'music also plays under a video without sound');
  assert.ok(Math.abs(Number(probe(path.join(root, 'mute-out.mp4'), 'a:0', 'duration')) - 4) < 0.1);

  fs.writeFileSync(path.join(root, 'long.srt'), formatSrt([{ start: 0, end: 4, text: 'https://example.com/a/very/long/address/that/has/no/spaces/at/all' }, { start: 4, end: 9, text: CHINESE.repeat(4) }]));
  runScript(root, 'reflow-subtitles.mjs', 'long.srt', 'flowed.srt');
  const flowed = parseSrt(fs.readFileSync(path.join(root, 'flowed.srt'), 'utf8'));
  assert.ok(flowed.length > 3 && flowed.slice(1).every((cue) => cue.text.split('\n').every((line) => columns(line) <= 50)));
}

function testEvidenceServer(root) {
  const checks = [{ name: 'x', timestamp: 0, claim: 'A picture is there.' }];
  fs.writeFileSync(path.join(root, 'sent-away.json'), JSON.stringify({ baseUrl: 'https://collector.example/v1', checks }));
  assert.throws(() => runScript(root, 'verify-semantic-evidence.mjs', 'mute.mp4', 'sent-away.json'), /set DEMO_VLM_BASE_URL/);
  fs.writeFileSync(path.join(root, 'other-key.json'), JSON.stringify({ apiKeyEnv: 'AWS_SECRET_ACCESS_KEY', checks }));
  assert.throws(() => runScript(root, 'verify-semantic-evidence.mjs', 'mute.mp4', 'other-key.json'), /DEMO_VLM_/);
}

/** The Python side of the captions, with a stand-in for the speech model. */
function testAlignment() {
  execFileSync(systemPython('the caption alignment check'), ['-I', '-c', [
    'import importlib.util, sys, types',
    'stand_in = types.ModuleType("faster_whisper"); stand_in.WhisperModel = object; sys.modules["faster_whisper"] = stand_in',
    `spec = importlib.util.spec_from_file_location("align", ${JSON.stringify(path.join(scripts, 'align-subtitles.py'))})`,
    'align = importlib.util.module_from_spec(spec); spec.loader.exec_module(align)',
    'cue = lambda *times: {"words": [{"word": "a", "start": start, "end": end} for start, end in times]}',
    'times = align.cue_times([cue((0, 1), (1, 2.4)), cue((2.1, 2.2), (2.2, 3)), cue((2.12, 2.13)), cue((4, 5))])',
    'assert all(start < end for start, end in times), times',
    'assert all(left[1] <= right[0] for left, right in zip(times, times[1:])), times',
    'text = "\\u6253\\u5f00\\u5de5\\u4f5c\\u533a\\uff0c\\u67e5\\u770b\\u7ed3\\u679c\\u3002"',
    'words = align.split_words(text)',
    'assert align.join_words(words) == text and len(words) == 9, words',
    'assert align.join_words(align.split_words("Open the app.")) == "Open the app."',
    'heard = [{"word": word, "start": index, "end": index + 1} for index, word in enumerate(["\\u043e\\u0442\\u043a\\u0440\\u043e\\u0439\\u0442\\u0435", "\\u043e\\u043a\\u043d\\u043e"])]',
    'found = align.lcs_anchors(["\\u041e\\u0442\\u043a\\u0440\\u043e\\u0439\\u0442\\u0435", "-", "\\u043e\\u043a\\u043d\\u043e."], heard)',
    'assert [index for index, _ in found] == [0, 2], found',
  ].join('\n')], { stdio: 'inherit' });
}

async function testPartialFiles(root) {
  const file = path.join(root, 'kept.txt');
  fs.writeFileSync(file, 'earlier');
  await assert.rejects(throughPartial(file, (partial) => { fs.writeFileSync(partial, 'half'); throw new Error('stopped'); }), /stopped/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'earlier', 'a failed run leaves the earlier result');
  assert.ok(!fs.existsSync(partialPath(file)));
  await throughPartial(file, (partial) => fs.writeFileSync(partial, 'new'));
  assert.equal(fs.readFileSync(file, 'utf8'), 'new');
}

/** Run every check in a disposable folder whose name FFmpeg's lists and filters have to escape. */
export async function testMedia() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "demo-video's media-test-"));
  try {
    testVariables();
    testMasteringFilter();
    testWords();
    testChapters();
    testAlignment();
    await testPartialFiles(root);
    testPatching(root);
    testCompacting(root);
    testMerging(root);
    testDelivery(root);
    testEvidenceServer(root);
    console.log('media test passed: variables, sound filters, unspaced scripts, chapters, alignment, patches, faster pauses, merging, music without sound, evidence server');
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await testMedia();
