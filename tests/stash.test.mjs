import test from 'node:test';
import assert from 'node:assert/strict';
import { activate as backend } from '../backend.mjs';
import { watchStash } from '../client.mjs';
import { deadline, localMinute } from '../model.mjs';

const thread = { kind: 'thread', id: 'same:id', title: '周报', harnessId: 'codex', projectTitle: '资料' };
const project = { kind: 'project', id: thread.id, title: '资料' };
const group = { kind: 'group', id: thread.id, title: thread.title };
const section = { kind: 'section', id: thread.id, title: '收藏' };
const remote = { ...thread, id: 'peer:site-2:same:id', harnessId: 'claude-code', projectTitle: '资料' };
const key = ({ kind, id }) => ({ kind, id });
const deferred = () => Promise.withResolvers();

function host(initial = {}, beforeWrite = async () => {}) {
  const methods = new Map();
  let settings = initial;
  backend({
    handle: (name, method) => methods.set(name, method),
    readSettings: async () => structuredClone(settings),
    writeSettings: async next => { await beforeWrite(); settings = structuredClone(next); return settings; },
  });
  const invoke = (method, params) => methods.get(method)(params);
  return { invoke, call: (method, item, dueAt) => invoke(method, { item, dueAt }), settings: () => settings };
}

function client(t, get, invoke) {
  let notify, view;
  const store = watchStash({
    signal: new AbortController().signal,
    storage: { get, onChange: listener => { notify = listener; return () => { notify = undefined; }; } },
    backend: { invoke },
    sidebar: { setStashed: (records, error = '') => { view = { records, error }; } },
  });
  t.after(() => store.dispose());
  return { store, send: stash => notify({ stash }), projected: () => view.records.map(key), view: () => view };
}

test('interleaved clients preserve independent targets, even with the same title, ID text, or project', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const entered = deferred(), release = deferred();
  const h = host({ unrelated: '保留' }, () => { entered.resolve(); return release.promise; });
  const pending = h.call('stash', thread, null);
  await entered.promise;
  const others = [project, group, section, remote].map(item => h.call('stash', item, null));
  release.resolve();
  await Promise.all([pending, ...others]);
  const records = h.settings().stash.records;
  const withoutVersion = ({ version, ...entry }) => entry;
  assert.deepEqual(records.map(withoutVersion), [thread, project, group, section, remote].map(item => ({ ...item, dueAt: null })));

  await Promise.all([h.call('reschedule', records[0], 2000), h.call('reschedule', records[4], 3000), h.call('restore', records[1])]);
  assert.deepEqual(h.settings().stash.records.map(withoutVersion), [
    { ...thread, dueAt: 2000 }, { ...group, dueAt: null }, { ...section, dueAt: null }, { ...remote, dueAt: 3000 },
  ]);
  assert.equal(h.settings().unrelated, '保留');
  // A new backend activation reads the shared setting, not an activation-local list.
  const next = host(h.settings());
  await next.call('restore', records[2]);
  assert.deepEqual(next.settings().stash.records.map(key), [thread, section, remote].map(key));
});

test('an expired/removed item cannot be revived by an outdated editor; a later write prunes overdue records', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 4000 });
  const h = host();
  await h.call('stash', thread, 4100);
  await h.call('stash', project, null);
  t.mock.timers.tick(100);
  const c = client(t, async () => h.settings(), h.invoke);
  const [expired, active] = h.settings().stash.records;
  await assert.rejects(c.store.mutate('reschedule', { item: expired, dueAt: 9000 }), /已恢复/);
  await assert.rejects(c.store.mutate('stash', { item: remote, dueAt: 4100 }), /未来/);
  await h.call('restore', active);
  assert.deepEqual(h.settings().stash.records, []);
  await assert.rejects(c.store.mutate('reschedule', { item: active, dueAt: null }), /已恢复/);
  await c.store.mutate('stash', { item: group, dueAt: null });
  assert.deepEqual(c.projected(), [key(group)]);
});

test('an old editor cannot replace, reschedule or remove another device’s new stash, including after upgrade', async t => {
  const old = { ...thread, dueAt: null };
  const timed = { ...remote, dueAt: Date.now() + 3_600_000 };
  const h = host({ stash: { revision: 8, records: [old, timed] } });
  const c = client(t, async () => h.settings(), h.invoke);
  await c.store.refresh();
  await h.call('restore', old);
  const replacement = (await h.call('stash', thread, null)).records.find(r => r.id === thread.id);
  for (const method of ['stash', 'restore', 'reschedule']) {
    await assert.rejects(c.store.mutate(method, { item: old, dueAt: Date.now() + 60_000 }), /另一端/);
    assert.deepEqual(h.settings().stash.records, [timed, replacement]);
    assert.deepEqual(c.view().records, [timed, replacement]);
  }
  await h.call('reschedule', replacement, timed.dueAt);
  await assert.rejects(c.store.mutate('restore', { item: replacement }), /另一端/);
  assert.equal(c.view().records.find(r => r.id === thread.id).dueAt, timed.dueAt);
  await c.store.mutate('restore', { item: timed });
  assert.deepEqual(c.projected(), [key(thread)]);
});

test('editing a deadline updates a single sidebar item even when its key and order stay unchanged', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const h = host();
  const c = client(t, async () => h.settings(), h.invoke);
  await c.store.mutate('stash', { item: thread, dueAt: null });
  await c.store.mutate('reschedule', { item: c.store.find(thread), dueAt: 3000 });
  assert.equal(c.view().records[0].dueAt, 3000);
  assert.equal(c.store.find(project), undefined);
  t.mock.timers.tick(2000);
  assert.equal(c.store.find(thread), undefined);
  assert.deepEqual(c.projected(), []);
});

test('a full stash leaves space to set deadlines and rejects oversized titles without losing records', async t => {
  const h = host();
  const c = client(t, async () => h.settings(), h.invoke);
  await c.store.mutate('stash', { item: { ...thread, title: '长'.repeat(349_425) }, dueAt: null });
  const before = h.settings().stash;
  await assert.rejects(c.store.mutate('stash', { item: { ...remote, title: '长'.repeat(200) }, dueAt: null }), /空间不足/);
  assert.deepEqual(h.settings().stash, before);
  const dueAt = Date.now() + 60_000;
  await c.store.mutate('reschedule', { item: before.records[0], dueAt });
  assert.equal(h.settings().stash.records[0].dueAt, dueAt);
  assert.ok(Buffer.byteLength(JSON.stringify({ settingsRevision: 2, values: h.settings() })) <= 1024 * 1024);
});

test('relaunch ignores past deadlines, orders manual last, and wakes at each next deadline without another notification', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const settings = { stash: { revision: 5, records: [
    { ...group, dueAt: null }, { ...thread, dueAt: 1120 }, { ...project, dueAt: 1000 }, { ...remote, dueAt: 1050 },
  ] } };
  const c = client(t, async () => settings);
  await c.store.refresh();
  assert.deepEqual(c.projected(), [remote, thread, group].map(key));
  t.mock.timers.tick(49);
  assert.deepEqual(c.view().records.map(key), [remote, thread, group].map(key));
  t.mock.timers.tick(1);
  assert.deepEqual(c.projected(), [thread, group].map(key));
  t.mock.timers.tick(70);
  assert.deepEqual(c.projected(), [key(group)]);
  c.send(settings.stash);
  assert.deepEqual(c.view().records.map(key), [key(group)]);
});

test('a shared deadline expires the latest targets and an unchanged reconnect clears the error', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const first = { revision: 1, records: [{ ...thread, dueAt: 1100 }] };
  const next = { revision: 2, records: [{ ...remote, dueAt: 1100 }, { ...group, dueAt: null }] };
  let offline = false;
  const c = client(t, async () => {
    if (offline) throw new Error('offline');
    return { stash: first };
  });
  await c.store.refresh();
  t.mock.timers.tick(60);
  c.send(next);
  assert.deepEqual(c.projected(), [key(remote), key(group)]);
  offline = true;
  await c.store.refresh();
  assert.equal(c.view().error, 'offline');
  c.send(next);
  assert.equal(c.view().error, '');
  t.mock.timers.tick(40);
  assert.deepEqual(c.projected(), [key(group)]);
});

test('old reads, notifications and RPC replies cannot re-hide a restored target after reconnect', async t => {
  const read = deferred(), reply = deferred();
  const record = { ...thread, dueAt: null };
  const old = { revision: 1, records: [record] }, restored = { revision: 2, records: [] };
  const c = client(t, () => read.promise, () => reply.promise);
  c.send(old);
  const saving = c.store.mutate('stash', { item: thread, dueAt: null });
  const refreshing = c.store.refresh();
  c.send(restored);
  read.resolve({ stash: old });
  reply.resolve(old);
  await Promise.all([saving, refreshing]);
  c.send(old);
  assert.deepEqual(c.projected(), []);
  assert.deepEqual(c.view().records, []);
  c.send({ revision: 3, records: [{ ...remote, dueAt: null }] });
  assert.deepEqual(c.projected(), [key(remote)]);
});

test('disposing while the first read is pending withdraws the projection permanently for that activation', async t => {
  const read = deferred();
  const c = client(t, () => read.promise);
  c.send({ revision: 2, records: [{ ...thread, dueAt: null }] });
  const refreshing = c.store.refresh();
  c.store.dispose();
  read.resolve({ stash: { revision: 3, records: [{ ...remote, dueAt: null }] } });
  await refreshing;
  assert.deepEqual(c.projected(), []);
});

test('pruning an expired entry on an unchanged save keeps the other editor valid', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 2000 });
  const active = { ...thread, version: 1, dueAt: null };
  const expired = { ...group, version: 2, dueAt: 2000 };
  const h = host({ stash: { revision: 2, records: [active, expired] } });
  await h.call('reschedule', active, null);
  assert.deepEqual(h.settings().stash.records, [active]);
  await h.call('restore', active);
  assert.deepEqual(h.settings().stash.records, []);
});

test('a no-op edit does not invalidate another open editor, and write failure does not poison the queue', async t => {
  const initial = { ...thread, version: 2, dueAt: null };
  let writes = 0;
  const h = host({ stash: { revision: 2, records: [initial] } }, async () => {
    if (++writes === 1) throw new Error('disk full');
  });
  const c = client(t, async () => h.settings(), h.invoke);
  await c.store.mutate('reschedule', { item: initial, dueAt: null });
  await assert.rejects(c.store.mutate('restore', { item: initial }), /disk full/);
  assert.deepEqual(c.projected(), [key(thread)]);
  await c.store.mutate('restore', { item: initial });
  assert.deepEqual(c.view().records, []);
  assert.equal(writes, 2);
});

test('waking during an outstanding read removes all expired rows, and a late error cannot replace a push', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10 });
  const pending = deferred();
  let reads = 0;
  const c = client(t, () => { reads++; return pending.promise; });
  c.send({ revision: 1, records: [
    { ...thread, dueAt: 20 }, { ...group, dueAt: null }, { ...remote, dueAt: 30 },
  ] });
  t.mock.timers.setTime(50);
  const refresh = c.store.refresh();
  assert.deepEqual(c.projected(), [key(group)]);
  pending.reject(new Error('offline'));
  await refresh;
  assert.equal(reads, 1);
  assert.equal(c.view().error, '');
  assert.deepEqual(c.view().records.map(key), [key(group)]);
});

test('the maximum timer delay never restores early or reorders manual items', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const c = client(t, async () => ({ stash: { revision: 3, records: [
    { ...thread, dueAt: null }, { ...project, dueAt: 1000 + 2_147_483_650 }, { ...group, dueAt: null },
  ] } }));
  await c.store.refresh();
  t.mock.timers.tick(2_147_483_647);
  assert.deepEqual(c.projected(), [project, thread, group].map(key));
  t.mock.timers.tick(3);
  assert.deepEqual(c.projected(), [thread, group].map(key));
});

test('presets use the local calendar and custom input must be a real future local minute', () => {
  const monday = +new Date(2024, 0, 1, 22, 25);
  const sunday = +new Date(2023, 11, 31, 13, 0);
  assert.equal(deadline('hour', '', monday), monday + 3_600_000);
  assert.equal(deadline('tomorrow', '', monday), +new Date(2024, 0, 2, 9));
  assert.equal(deadline('monday', '', monday), +new Date(2024, 0, 8, 9));
  assert.equal(deadline('monday', '', sunday), +new Date(2024, 0, 1, 9));
  assert.equal(deadline('manual', '', monday), null);
  const future = new Date(2024, 1, 29, 9, 15);
  assert.equal(deadline('custom', localMinute(future), monday), +future);
  for (const invalid of ['', '2024-02-30T08:00', '2024-01-01T22:25', '2023-12-31T15:00']) {
    assert.throws(() => deadline('custom', invalid, monday), /未来|晚于/);
  }
});
