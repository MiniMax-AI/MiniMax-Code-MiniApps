const $ = id => document.getElementById(id);

export function label(item) {
  const kind = item.kind === 'image' ? '图片' : '文本';
  return item.alias || `${kind} ${String(item.id).padStart(2, '0')}`;
}

// Display names never become filenames or history fields. IDs stay stable after
// reordering and deleting, even if two rows have the same temporary name.
export function queueView(items, { select, remove, render }) {
  const entries = $('entries');
  const dialog = $('manage');
  const input = $('alias');
  let current = null;
  let deleting = false;
  function reset() {
    deleting = false;
    $('remove').textContent = '删除';
    $('remove').classList.remove('primary');
    $('alias-guide').textContent = '名称只在当前队列显示，不会写入下载或历史。';
  }
  function manage(item) {
    current = item;
    input.value = label(item);
    $('pin').textContent = item.pinned ? '取消置顶' : '置顶';
    reset();
    dialog.showModal();
  }
  function forget() {
    current = null;
    input.value = '';
  }
  dialog.onclose = () => { if (!dialog.open) forget(); };
  input.oninput = reset;
  $('rename-form').onsubmit = event => {
    event.preventDefault();
    if (!current) return;
    const name = input.value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
    if (!name) {
      $('alias-guide').textContent = '请输入名称。';
      input.focus();
      return;
    }
    current.alias = name;
    dialog.close();
    render();
  };
  $('pin').onclick = () => {
    if (!current) return;
    current.pinned = !current.pinned;
    const target = current;
    dialog.close();
    items.sort((a,b) => Number(b.pinned) - Number(a.pinned) || a.id - b.id);
    entries.replaceChildren(...items.map(item => item.row));
    render();
    target.row.scrollIntoView({block:'nearest'});
    target.row.querySelector('.more').focus({preventScroll:true});
  };
  $('remove').onclick = () => {
    if (!current) return;
    if (!deleting) {
      deleting = true;
      $('alias-guide').textContent = '从队列移除后，本次编辑会丢失。已存历史和原文件不受影响。';
      $('remove').textContent = '确认删除';
      $('remove').classList.add('primary');
      return;
    }
    const target = current;
    dialog.close();
    forget();
    remove(target);
  };
  function add(item) {
    const row = $('entry-template').content.firstElementChild.cloneNode(true);
    const button = row.querySelector('.entry');
    item.row = row;
    item.pinned = false;
    button.dataset.id = item.id;
    button.querySelector('use').setAttribute('href', `#icon-${item.kind}`);
    button.onclick = () => select(item);
    row.querySelector('.more').onclick = () => manage(item);
    entries.append(row);
  }
  function update(selected) {
    $('queue-count').textContent = items.length;
    $('queue-label').textContent = `队列 ${items.length}`;
    for (const item of items) {
      const { row } = item;
      const button = row.querySelector('.entry');
      const name = label(item);
      const confirmed = Boolean(item.approval?.blob);
      const state = (item.pinned ? '置顶 · ' : '') + (confirmed ? '已确认' : item.working ? '识别中' : '待确认');
      button.setAttribute('aria-current', String(item === selected));
      button.setAttribute('aria-label', `${name}，${state}`);
      button.title = name;
      button.classList.toggle('confirmed', confirmed);
      button.querySelector('.entry-name').textContent = name;
      button.querySelector('.entry-state').textContent = state;
      row.querySelector('.more').setAttribute('aria-label', `${name}，更多`);
    }
  }
  return {add, update, forget};
}
