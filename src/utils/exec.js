import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export async function runCmd(bin, args, opts = {}) {
  const { stdout, stderr } = await execFileAsync(bin, args, {
    maxBuffer: 64 * 1024 * 1024,
    ...opts,
  });
  return { stdout, stderr };
}

export async function mapPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await fn(items[i], i);
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}
