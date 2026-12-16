/**
 * Host list module: rendering, filters and card actions.
 * Persistence and validation live in the Node store; this module only renders
 * what the server returns and forwards user intent.
 */

const TYPE_LABEL = { rdp: 'RDP', ssh: 'SSH', vnc: 'VNC' };

export function createHostList({ listEl, emptyEl, countEl, callbacks }) {
  let hosts = [];
  let statuses = new Map();

  function statusOf(hostId) {
    return statuses.get(hostId) ?? null;
  }

  /** Replace runtime status for a host (driven by session events). */
  function setStatus(hostId, status, message) {
    statuses.set(hostId, { status, message });
    render();
  }

  function clearStatus(hostId) {
    if (statuses.delete(hostId)) render();
  }

  function render() {
    listEl.replaceChildren();
    const hasHosts = hosts.length > 0;
    emptyEl.hidden = hasHosts;
    countEl.textContent = hasHosts ? '共 ' + hosts.length + ' 台主机' : '';

    for (const host of hosts) {
      const live = statusOf(host.id);
      const card = document.createElement('li');
      card.className = 'host-card';
      card.dataset.hostId = host.id;
      if (live) card.dataset.status = live.status;

      // --- title row
      const head = document.createElement('div');
      head.className = 'host-head';
      const name = document.createElement('span');
      name.className = 'host-name';
      name.textContent = host.name;
      name.title = host.name;
      const type = document.createElement('span');
      type.className = 'badge badge-' + host.type;
      type.textContent = TYPE_LABEL[host.type] ?? host.type;
      head.append(name, type);
      // Which RDP engine this host will use, stated before connecting: the
      // built-in engine needs no guacd, and a host pinned to the fallback is
      // worth seeing at a glance.
      if (host.type === 'rdp') {
        const engine = document.createElement('span');
        engine.className = 'badge badge-engine';
        const pinned = host.rdpEngine === 'wasm' || host.rdpEngine === 'guacd' ? host.rdpEngine : null;
        engine.textContent = pinned === 'guacd' ? 'guacd' : pinned === 'wasm' ? 'wasm' : 'wasm（默认）';
        engine.title = pinned
          ? '该主机固定使用 ' + pinned + ' 引擎'
          : '跟随应用设置：内建 wasm';
        head.append(engine);
      }
      if (host.favorite) {
        const star = document.createElement('span');
        star.className = 'host-star';
        star.textContent = '★';
        star.title = '已收藏';
        head.append(star);
      }

      // --- target row
      const target = document.createElement('div');
      target.className = 'host-target';
      const user = host.username ? host.username + '@' : '';
      target.textContent = user + host.host + ':' + host.port;
      target.title = target.textContent;

      // --- tags
      const tags = document.createElement('div');
      tags.className = 'host-tags';
      if (host.group) {
        const groupTag = document.createElement('span');
        groupTag.className = 'tag';
        groupTag.textContent = '#' + host.group;
        tags.append(groupTag);
      }
      for (const tag of host.tags ?? []) {
        const chip = document.createElement('span');
        chip.className = 'tag';
        chip.textContent = tag;
        tags.append(chip);
      }

      // --- live state
      const state = document.createElement('div');
      state.className = 'host-state';
      if (live) {
        state.classList.add('state-' + live.status);
        state.textContent =
          live.status === 'connecting'
            ? '连接中…'
            : live.status === 'connected'
              ? '已连接'
              : '失败' + (live.message ? '：' + live.message : '');
      }

      // --- actions: one-click connect is the point of this list
      const actions = document.createElement('div');
      actions.className = 'host-actions';
      const connect = document.createElement('button');
      connect.type = 'button';
      connect.className = 'btn btn-sm btn-primary';
      // SSH hosts may run several parallel sessions, so the button never turns
      // into "open" for them - it always opens another tab.
      connect.textContent =
        live?.status === 'failed'
          ? '重试'
          : host.type === 'ssh'
            ? live?.status === 'connected'
              ? '再连一个'
              : '连接'
            : live?.status === 'connected'
              ? '打开会话'
              : '连接';
      connect.disabled = live?.status === 'connecting';
      connect.addEventListener('click', () => callbacks.onConnect(host));

      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'btn btn-sm btn-ghost';
      edit.textContent = '编辑';
      edit.addEventListener('click', () => callbacks.onEdit(host));

      const fav = document.createElement('button');
      fav.type = 'button';
      fav.className = 'btn btn-sm btn-ghost';
      fav.textContent = host.favorite ? '取消收藏' : '收藏';
      fav.addEventListener('click', () => callbacks.onToggleFavorite(host));

      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'btn btn-sm btn-ghost';
      copy.textContent = '复制';
      copy.addEventListener('click', () => callbacks.onDuplicate(host));

      const ask = document.createElement('button');
      ask.type = 'button';
      ask.className = 'btn btn-sm btn-ghost';
      ask.textContent = '求助 Agent';
      ask.title = '把该主机的信息与最近错误整理成提问，发送前可编辑';
      ask.addEventListener('click', () => callbacks.onAskAgent(host));

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'btn btn-sm btn-ghost';
      del.textContent = '删除';
      del.addEventListener('click', () => callbacks.onDelete(host));

      actions.append(connect, edit, fav, ask, copy, del);

      card.append(head, target);
      if (tags.childElementCount) card.append(tags);
      if (live) card.append(state);
      card.append(actions);
      listEl.append(card);
    }
  }

  return {
    setHosts(next) {
      hosts = next;
      render();
    },
    setStatus,
    clearStatus,
    render,
    get hosts() {
      return hosts;
    },
  };
}
