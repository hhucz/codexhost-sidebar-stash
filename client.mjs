import { liveRecords, readStash } from './model.mjs';

let collator;
const compareRecords = (a, b) =>
  (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity) ||
  (collator ??= new Intl.Collator('zh-CN')).compare(a.title, b.title);

export function watchStash(api) {
  let revision = -1, refreshing, timer, closed = false;
  let records = [], syncError = '';
  const setError = error => {
    syncError = String(error?.message || error);
    api.sidebar.setStashed(records, syncError);
  };
  function schedule(now) {
    clearTimeout(timer);
    const due = records[0]?.dueAt;
    timer = due == null ? undefined : setTimeout(expire, Math.min(due - now, 2_147_483_647));
  }
  function project(next, now) {
    const due = records[0]?.dueAt;
    records = next;
    if (due !== records[0]?.dueAt) schedule(now);
    api.sidebar.setStashed(records, syncError);
  }
  function expire() {
    if (closed) return;
    const now = Date.now();
    // Timed entries are a sorted prefix. A suspended tab may miss several deadlines.
    let first = 0;
    while (records[first]?.dueAt != null && records[first].dueAt <= now) first++;
    if (first) project(records.slice(first), now);
    else schedule(now);
  }
  const skip = next => next < revision || (next === revision && !syncError);
  function accept(state) {
    if (closed || skip(state.revision)) return;
    const now = Date.now();
    syncError = '';
    revision = state.revision;
    project(liveRecords(state.records, now).sort(compareRecords), now);
  }
  const receive = settings => {
    if (closed) return;
    // The backend reply and storage notification can carry the same committed revision.
    const incoming = settings?.stash?.revision;
    if (Number.isSafeInteger(incoming) && incoming > 0 && skip(incoming)) return;
    try { accept(readStash(settings)); }
    catch (error) { setError(error); }
  };
  const unsubscribe = api.storage.onChange(receive);
  function refresh() {
    if (closed) return;
    if (records[0]?.dueAt != null) expire();
    if (refreshing) return refreshing;
    const observed = revision;
    refreshing = api.storage.get().then(receive, error => {
      if (!closed && observed === revision) setError(error);
    }).finally(() => { refreshing = undefined; });
    return refreshing;
  }
  void refresh();
  return {
    refresh,
    find: ({ kind, id }) => records.find(item => item.kind === kind && item.id === id),
    async mutate(method, { item, ...params }) {
      const { kind, id, version } = item;
      params.item = method === 'stash' ? item : { kind, id, ...(version !== undefined && { version }) };
      const state = await api.backend.invoke(method, params);
      accept(state);
      if (state.error) throw new Error(state.error);
    },
    dispose() {
      if (closed) return;
      closed = true;
      unsubscribe();
      clearTimeout(timer);
      if (!api.signal.aborted) api.sidebar.setStashed([]);
    },
  };
}
