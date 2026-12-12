const kinds = new Set(['thread', 'group', 'project', 'section']);
const empty = { revision: 0, records: [] };

function checkKey(item) {
  if (!kinds.has(item?.kind) || typeof item.id !== 'string' || !item.id.length) {
    throw new Error('缺少有效的侧栏条目标识。');
  }
}

function checkItem(item) {
  checkKey(item);
  if (typeof item.title !== 'string' ||
      (item.harnessId !== undefined && typeof item.harnessId !== 'string') ||
      (item.projectTitle !== undefined && typeof item.projectTitle !== 'string')) {
    throw new Error('侧栏条目信息无效。');
  }
}

function validDate(value) {
  return Number.isSafeInteger(value) && Math.abs(value) <= 8.64e15;
}

export function readStash(settings) {
  const state = settings.stash;
  if (state === undefined) return empty;
  if (!Number.isSafeInteger(state?.revision) || state.revision < 1 || !Array.isArray(state.records)) {
    throw new Error('无法识别暂存记录的数据格式。');
  }
  for (const record of state.records) {
    checkItem(record);
    if (record.version !== undefined && (!Number.isSafeInteger(record.version) || record.version < 1 || record.version > state.revision)) {
      throw new Error('暂存条目版本无效。');
    }
    if (record.dueAt !== null && !validDate(record.dueAt)) throw new Error('暂存时间无效。');
  }
  return state;
}

export function liveRecords(records, now) {
  return records.filter(r => r.dueAt === null || r.dueAt > now);
}

export function updateStash(state, method, { item, dueAt }, now) {
  if (method === 'stash') checkItem(item);
  else checkKey(item);
  const records = liveRecords(state.records, now);
  const index = records.findIndex(r => r.kind === item.kind && r.id === item.id);
  const current = records[index];
  const revision = state.revision + 1;
  // CH redacts thrown backend errors. Expected conflicts return the authoritative snapshot.
  if (current && (method === 'stash' || current.version !== item.version)) {
    return { ...state, error: '该条目已在另一端更新，请关闭后从侧栏重新操作。' };
  }
  if (method !== 'restore' && dueAt !== null && (!validDate(dueAt) || dueAt <= now)) {
    return { ...state, error: '请选择未来的恢复时间。' };
  }
  const pruned = records.length !== state.records.length;
  if (method === 'restore') {
    if (!current && !pruned) return state;
    if (current) records.splice(index, 1);
  } else if (method === 'reschedule') {
    if (!current) return { ...state, error: '该条目已恢复，不再需要修改时间。' };
    if (current.dueAt === dueAt && !pruned) return state;
    if (current.dueAt !== dueAt) records[index] = { ...current, dueAt, version: revision };
  } else if (method === 'stash') {
    const { kind, id, title, harnessId, projectTitle } = item;
    records.push({ kind, id, title, dueAt, version: revision, ...(harnessId && { harnessId }), ...(projectTitle && { projectTitle }) });
  } else throw new Error('未知暂存操作。');
  return { revision, records };
}

const pad = n => String(n).padStart(2, '0');
export function localMinute(date) {
  return `${String(date.getFullYear()).padStart(4, '0')}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function deadline(choice, custom, now = Date.now()) {
  if (choice === 'manual') return null;
  if (choice === 'hour') return now + 3_600_000;
  if (choice === 'custom') {
    const date = new Date(custom);
    if (!Number.isFinite(+date) || localMinute(date) !== custom || +date <= now) {
      throw new Error('请选择有效的本地日期和时间，且晚于现在。');
    }
    return +date;
  }
  const date = new Date(now);
  if (choice !== 'tomorrow' && choice !== 'monday') throw new Error('请选择恢复时间。');
  date.setDate(date.getDate() + (choice === 'tomorrow' ? 1 : ((8 - date.getDay()) % 7 || 7)));
  date.setHours(9, 0, 0, 0);
  return +date;
}
