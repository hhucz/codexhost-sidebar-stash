import { deadline, localMinute } from './model.mjs';

const kindNames = { group: '群聊', section: '分区', project: '项目', thread: '会话' };
const styles = `
:host { display:contents; --line:color-mix(in srgb,currentColor 20%,transparent); --soft:color-mix(in srgb,currentColor 6%,transparent); --accent:var(--dsw-alias-state-business-primary,Highlight); }
* { box-sizing:border-box; }
[hidden] { display:none !important; }
h2,p { margin:0; overflow-wrap:anywhere; line-height:1.5; }
h2 { font-size:1.12rem; }
.note { font-size:.85rem; margin-block-start:.4rem; }
button,select,input { font:inherit; color:inherit; line-height:1.5; min-block-size:2.4rem; border:1px solid var(--line); border-radius:8px; background:transparent; padding:.35rem .7rem; }
button { cursor:pointer; } button:hover:not(:disabled) { background:var(--soft); } button:disabled { opacity:.58; cursor:wait; }
:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
.notice { margin-block:.65rem; } .notice:empty { display:none; }
dialog { color:var(--dsw-alias-label-primary,CanvasText); background:var(--dsw-alias-bg-layer-1,Canvas); border:1px solid var(--line); border-radius:16px; box-shadow:0 14px 50px #0004; inline-size:min(25rem,calc(100% - 24px)); max-inline-size:calc(100% - 24px); max-block-size:calc(100% - 24px); padding:clamp(16px,5vw,24px); margin:auto; overflow:auto; }
dialog::backdrop { background:rgb(0 0 0/.4); }
.selected { padding:.65rem .75rem; background:var(--soft); border-radius:8px; margin-block:.75rem 1rem; }
label { display:grid; gap:.35rem; margin-block:.65rem; font-size:.9rem; } select,input { inline-size:100%; min-inline-size:0; background:var(--dsw-alias-bg-layer-1,Canvas); }
footer { display:flex; justify-content:flex-end; gap:.55rem; margin-block-start:1rem; }
.primary,.primary:hover:not(:disabled) { background:var(--accent); color:var(--dsw-alias-label-on-business,HighlightText); border-color:transparent; }
`;

export function createEditor(container, mutate, harnesses) {
  const doc = container.ownerDocument;
  const el = (tag, text, cls) => {
    const node = doc.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const root = container.attachShadow({ mode: 'open' });
  const dialog = el('dialog');
  dialog.lang = 'zh-CN';
  const form = el('form');
  form.noValidate = true;
  const heading = el('h2');
  heading.id = 'stash-editor-title';
  dialog.setAttribute('aria-labelledby', heading.id);
  const selected = el('p', '', 'selected');
  const label = el('label', '何时回到侧栏？');
  const choice = el('select');
  choice.autofocus = true;
  for (const [value, text] of [['manual', '仅手动恢复'], ['hour', '一小时后'], ['tomorrow', '明天上午 9:00'], ['monday', '下周一上午 9:00'], ['custom', '自定义日期和时间']]) {
    const option = el('option', text);
    option.value = value;
    choice.append(option);
  }
  label.append(choice);
  const dateLabel = el('label', '本地日期和时间');
  const input = el('input');
  input.type = 'datetime-local';
  dateLabel.append(input);
  const note = el('p', '', 'note');
  const updateChoice = () => {
    const isCustom = choice.value === 'custom';
    dateLabel.hidden = !isCustom;
    if (isCustom) input.min = localMinute(new Date(Date.now() + 60_000));
    note.textContent = choice.value === 'manual' ? '在侧栏「视图选项」中选择「仅显示已暂存」，即可从条目菜单恢复。' : '按本地时间恢复，只回到侧栏，不会打开条目。';
  };
  choice.onchange = updateChoice;
  const error = el('p', '', 'notice');
  error.setAttribute('role', 'alert');
  const cancel = el('button', '取消');
  cancel.type = 'button';
  const submit = el('button', '', 'primary');
  const footer = el('footer');
  footer.append(cancel, submit);
  form.append(heading, selected, label, dateLabel, note, error, footer);
  dialog.append(form);
  root.append(el('style', styles), dialog);
  cancel.onclick = () => dialog.close();
  dialog.oncancel = event => { if (submit.disabled) event.preventDefault(); };

  return item => {
    if (dialog.open) return;
    const editing = item.dueAt !== undefined;
    const initialDate = item.dueAt == null ? '' : localMinute(new Date(item.dueAt));
    const action = editing ? '保存时间' : '暂存';
    const kind = kindNames[item.kind];
    const agent = item.harnessId && (harnesses?.describe(item.harnessId)?.name || item.harnessId);
    heading.textContent = editing ? '修改恢复时间' : '暂存条目';
    selected.textContent = [
      kind, agent && `智能体：${agent}`, item.projectTitle && `项目：${item.projectTitle}`,
      item.title || `未命名${kind}`,
    ].filter(Boolean).join(' · ');
    choice.value = initialDate ? 'custom' : 'manual';
    input.value = initialDate;
    submit.textContent = action;
    error.textContent = '';
    updateChoice();

    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled) return;
      error.textContent = '';
      let dueAt;
      try {
        const now = Date.now();
        dueAt = choice.value === 'custom' && input.value === initialDate && item.dueAt > now
          ? item.dueAt : deadline(choice.value, input.value, now);
      } catch (reason) {
        error.textContent = reason.message;
        input.focus();
        return;
      }
      submit.disabled = cancel.disabled = choice.disabled = input.disabled = true;
      submit.textContent = '保存中…';
      try {
        await mutate(editing ? 'reschedule' : 'stash', { item, dueAt });
        dialog.close();
      } catch (reason) {
        error.textContent = `未能保存：${reason.message || reason}`;
      } finally {
        submit.disabled = cancel.disabled = choice.disabled = input.disabled = false;
        submit.textContent = action;
        if (dialog.open) submit.focus();
      }
    };
    dialog.showModal();
  };
}
