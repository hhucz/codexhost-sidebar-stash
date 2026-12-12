import { readStash, updateStash } from './model.mjs';

// Reserve enough of CH's 1 MiB settings envelope to put a deadline on every manual entry.
const limit = 1024 * 1024;
const max = Number.MAX_SAFE_INTEGER;
const digits = String(max).length;
const versionBytes = ',"version":'.length + digits;
const maxGrowth = versionBytes + digits - 'null'.length;

function fitsSettings(values, adding) {
  const size = Buffer.byteLength(JSON.stringify({ settingsRevision: max, values }));
  if (!adding) return size <= limit;
  const { revision, records } = values.stash;
  // Most boxes fit even if every entry is an unversioned manual record.
  if (size + digits + records.length * maxGrowth <= limit) return true;
  let reserved = digits - String(revision).length;
  for (const { dueAt, version } of records) {
    reserved += digits - String(dueAt).length;
    reserved += version === undefined ? versionBytes : digits - String(version).length;
  }
  return size + reserved <= limit;
}

export function activate(ctx) {
  // Host settings writes replace the whole object; serialize the read with its write.
  let tail = Promise.resolve();
  for (const method of ['stash', 'reschedule', 'restore']) {
    ctx.handle(method, params => {
      const operation = tail.then(async () => {
        const settings = await ctx.readSettings();
        const before = readStash(settings);
        const stash = updateStash(before, method, params, Date.now());
        if (stash === before || stash.error) return stash;
        const next = { ...settings, stash };
        if (method !== 'restore' && !fitsSettings(next, method === 'stash')) {
          return { ...before, error: '暂存空间不足，请先恢复部分条目。' };
        }
        return (await ctx.writeSettings(next)).stash;
      });
      // The queue must not retain the last snapshot or inherit a failed write.
      tail = operation.then(() => {}, () => {});
      return operation;
    });
  }
  return () => tail;
}
