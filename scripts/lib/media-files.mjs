// Files that FFmpeg reads and writes: lists of parts, and results that appear only once they are complete.

import fs from 'node:fs';
import path from 'node:path';

/** Whether two paths lead to the same file. */
export function samePath(left, right) {
  const real = (file) => (fs.existsSync(file) ? fs.realpathSync.native(file) : path.resolve(file));
  const [first, second] = [real(left), real(right)];
  return process.platform === 'linux' ? first === second : first.toLowerCase() === second.toLowerCase();
}

/** Refuse a result that would replace one of the files it is made from. */
export function refuseOverwrite(output, inputs) {
  if (inputs.some((file) => samePath(file, output))) {
    throw new Error(`${output} is one of the files this command reads. Choose another name for the result.`);
  }
}

/** The contents of a list for FFmpeg's concat reader. `seconds` gives the length of every file, where it is known exactly. */
export function concatList(files, seconds = null) {
  return `${files.map((file, index) => `file '${path.resolve(file).replaceAll('\\', '/').replaceAll("'", "'\\''")}'`
    + (seconds ? `\nduration ${seconds[index].toFixed(6)}` : '')).join('\n')}\n`;
}

/** The name a file has while it is written, with the same extension. */
export function partialPath(output) {
  const { dir, name, ext } = path.parse(output);
  return path.join(dir, `${name}.partial${ext}`);
}

/** The same as throughPartial, for a `write` that returns only once the file is complete. */
export function throughPartialSync(output, write) {
  const partial = partialPath(output);
  fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
  try {
    write(partial);
    fs.renameSync(partial, output);
  } catch (error) {
    fs.rmSync(partial, { force: true });
    throw error;
  }
}

/** Refuse a name that would lead out of its folder or that a file system changes, such as ".." or "intro.". */
export function checkName(name, what) {
  if (typeof name !== 'string' || !/^[\w-](?:[\w.-]*[\w-])?$/.test(name)) {
    throw new Error(`The ${what} name ${JSON.stringify(name)} may hold letters, digits, dashes, underscores, and dots between them.`);
  }
  return name;
}

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/** Do `work` while no other run works in the same place; `file` says who does. What a stopped run left is taken over. */
export async function withLock(file, what, work) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const claim = () => fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
  try {
    claim();
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const owner = Number(fs.readFileSync(file, 'utf8'));
    if (owner && isRunning(owner)) throw new Error(`Another run (process ${owner}) is working on ${what}. Wait for it to end. If nothing runs, delete ${file}.`);
    fs.rmSync(file, { force: true });
    claim();
  }
  try {
    return await work();
  } finally {
    fs.rmSync(file, { force: true });
  }
}

/** Let `write` fill a partial file and give it its name afterwards, so a failed run leaves an earlier result alone. */
export async function throughPartial(output, write) {
  const partial = partialPath(output);
  fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
  try {
    const result = await write(partial);
    fs.renameSync(partial, output);
    return result;
  } catch (error) {
    fs.rmSync(partial, { force: true });
    throw error;
  }
}
