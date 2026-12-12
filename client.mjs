import { liveRecords, readStash } from './model.mjs';

const compareTitles = new Intl.Collator('zh-CN').compare;
const compareRecords = (a, b) =>
  (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity) || compareTitles(a.title, b.title);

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
    if (due != null) timer = setTimeout(expire, Math.min(due - now, 2_147_483_647));
  }
  function project(next, now) {
    records = next;
    schedule(now);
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
  function accept(state) {
    if (closed || state.revision < revision) return;
    if (state.revision === revision && !syncError) return;
    const now = Date.now();
    syncError = '';
    revision = state.revision;
    project(liveRecords(state.records, now).sort(compareRecords), now);
  }
  const receive = settings => {
    if (closed) return;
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
