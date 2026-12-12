import { watchStash } from './client.mjs';
import { createEditor } from './ui.mjs';

export function activate(api) {
  if (typeof api.sidebar?.setStashed !== 'function') {
    throw new Error('当前 CH Web 缺少暂存接口，请先安装配套的侧栏补丁。');
  }
  const mount = api.dom.mount('app');
  if (!mount) throw new Error('当前 CH 界面不支持暂存编辑器。');
  const store = watchStash(api);
  const doc = mount.container.ownerDocument;
  const browser = doc.defaultView;
  let open;
  api.sidebar.registerAction({
    id: 'stash',
    title: { en: 'Stash…', 'zh-CN': '暂存…' },
    run(item) {
      open ??= createEditor(mount.container, store.mutate, api.harnesses);
      open(store.find(item) ?? item);
    },
    restore: {
      title: { en: 'Restore from stash', 'zh-CN': '从暂存恢复' },
      async run(key) {
        const item = store.find(key);
        if (!item) return;
        try { await store.mutate('restore', { item }); }
        catch (error) {
          if (!api.signal.aborted) browser.alert(`未能恢复：${error.message || error}`);
        }
      },
    },
  });
  const wake = () => { if (!doc.hidden) void store.refresh(); };
  const options = { signal: api.signal };
  doc.addEventListener('visibilitychange', wake, options);
  browser.addEventListener('pageshow', event => { if (event.persisted) wake(); }, options);
  browser.addEventListener('online', wake, options);
  return store.dispose;
}
