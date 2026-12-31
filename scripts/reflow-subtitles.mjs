import fs from 'node:fs';
import { formatSrt, parseSrt } from './lib/captions.mjs';
import { columns, joinWords, splitWords } from './lib/text-words.mjs';
import { readChapters, readWords, wrapPhrase, writeChapters, writeWords } from './lib/word-timings.mjs';

const [inputPath, outputPath, ...options] = process.argv.slice(2);
if (!inputPath || !outputPath) {
  console.error('Usage: node reflow-subtitles.mjs <input.srt> <output.srt> [--max-words 9] [--max-line-chars 42]');
  process.exit(1);
}

function optionValue(name, fallback) {
  const index = options.indexOf(name);
  if (index < 0) return fallback;
  const value = Number(options[index + 1]);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} requires a positive integer.`);
  return value;
}

const maxWords = optionValue('--max-words', 9);
const maxLineChars = optionValue('--max-line-chars', 42);

/** Cut the words of a cue into captions of at most `maxWords` words and two lines. */
function splitCue(text) {
  const chunks = [];
  let current = [];
  for (const word of splitWords(text)) {
    const candidate = [...current, word];
    if (current.length && (candidate.length > maxWords || columns(joinWords(candidate)) > maxLineChars * 2)) {
      chunks.push(current);
      current = [word];
      continue;
    }
    current = candidate;
    if (current.length >= 5 && /[.!?;:。！？；：]$/.test(word)) {
      chunks.push(current);
      current = [];
    }
  }
  if (current.length) chunks.push(current);
  return chunks;
}

const sourceCues = parseSrt(fs.readFileSync(inputPath, 'utf8'));
const outputCues = [];
for (const cue of sourceCues) {
  const chunks = splitCue(cue.text);
  const weights = chunks.map((chunk) => columns(joinWords(chunk)));
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  let cursor = cue.start;
  chunks.forEach((chunk, index) => {
    const end = index === chunks.length - 1
      ? cue.end
      : cursor + (cue.end - cue.start) * (weights[index] / totalWeight);
    outputCues.push({ start: cursor, end, text: wrapPhrase(chunk, maxLineChars) });
    cursor = end;
  });
}

fs.writeFileSync(outputPath, formatSrt(outputCues), 'utf8');
// Reflowing moves cue boundaries, not times, so word timings and chapters carry over unchanged.
writeWords(outputPath, readWords(inputPath));
writeChapters(outputPath, readChapters(inputPath));
console.log(`reflowed ${sourceCues.length} cue(s) into ${outputCues.length} closed-caption cue(s)`);
