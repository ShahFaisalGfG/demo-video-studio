// Words, line width, and line breaks for every script. Chinese, Japanese, Thai, and some others write no spaces between
// words, so a caption in them has to be cut into words before it can be wrapped, timed, or highlighted.

const SPACELESS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\u3000-\u303f\u30fc\uff00-\uffef]/u;
const DOUBLE_WIDTH = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\u30fc\uff01-\uff60]/u;
const OPENING = /[\p{Ps}\p{Pi}]/u;
const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });

const firstOf = (text) => String.fromCodePoint(text.codePointAt(0));
const lastOf = (text) => [...text].at(-1);

/** Whether a line may break between two neighbouring pieces of an unspaced text. */
function breaksBetween(before, after) {
  const [last, first] = [lastOf(before), firstOf(after)];
  const closes = /\p{P}|\p{M}/u.test(first) && !OPENING.test(first);
  return SPACELESS.test(last) && SPACELESS.test(first) && !OPENING.test(last) && !closes;
}

function splitToken(token) {
  if (!SPACELESS.test(token)) return [token];
  const pieces = [];
  for (const { segment } of segmenter.segment(token)) {
    if (pieces.length && !breaksBetween(pieces.at(-1), segment)) pieces[pieces.length - 1] += segment;
    else pieces.push(segment);
  }
  return pieces;
}

/** The words of a text. A space that stands between two words of an unspaced script stays with the first one. */
export function splitWords(text) {
  const tokens = String(text).split(/(\s+)/);
  const words = [];
  for (let index = 0; index < tokens.length; index += 2) {
    if (!tokens[index]) continue;
    const gap = tokens[index - 1];
    if (words.length && gap && !gap.includes('\n') && SPACELESS.test(lastOf(words.at(-1))) && SPACELESS.test(firstOf(tokens[index]))) {
      words[words.length - 1] += ' ';
    }
    words.push(...splitToken(tokens[index]));
  }
  return words;
}

/**
 * A text as the units a phrase is looked up by: lower-case words without punctuation, and single characters where the
 * script writes no spaces, because the same characters can be cut into words in more than one way.
 */
export function searchUnits(text) {
  return [...String(text ?? '').toLowerCase().matchAll(/[\p{L}\p{M}\p{N}]+/gu)]
    .flatMap(([run]) => run.split(new RegExp(`(${SPACELESS.source})`, 'u')).filter(Boolean));
}

/** What stands between two neighbouring words: a space, or nothing where the script writes none. */
export function separator(before, after) {
  return /\s$/.test(before) || (SPACELESS.test(lastOf(before)) && SPACELESS.test(firstOf(after))) ? '' : ' ';
}

/** Words put together again. */
export function joinWords(words) {
  return words.reduce((text, word) => (text ? text + separator(text, word) + word : word), '').trimEnd();
}

/** The width of a text in columns: a Chinese, Japanese, or Korean character takes the room of two letters. */
export function columns(text) {
  let count = 0;
  for (const character of text) count += DOUBLE_WIDTH.test(character) ? 2 : 1;
  return count;
}

/** Break the lines of an unspaced text at `limit` columns; a text with spaces is left to the player, which wraps it itself. */
export function wrapUnspaced(text, limit) {
  return text.split('\n').flatMap((line) => {
    if (!SPACELESS.test(line) || columns(line) <= limit) return [line];
    const lines = [[]];
    for (const word of splitWords(line)) {
      if (lines.at(-1).length && columns(joinWords([...lines.at(-1), word])) > limit) lines.push([]);
      lines.at(-1).push(word);
    }
    return lines.map(joinWords);
  }).join('\n');
}
