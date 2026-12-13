// views/comment.mjs：自动发言与评论监听（从 app.js 纯拆出）
  // ---- ③ 自动发言 ----
  const lines = (v) => v.split('\n').map(s => s.trim()).filter(Boolean);
  $('btn-comment-start').onclick = async () => {
    if (!requireActiveIdentity('comment-error', 'comment-status')) return;
    setError('comment-error', ''); setStatus('comment-status', '启动中…');
    // 只写「置顶」而没有内容的行直接丢弃：绝不把「置顶」两个字当成一条真实发言发出去
    const rawLines = lines($('comment-messages').value).filter(s => !/^置顶[\s\u3000]*$/.test(s));
    if (!rawLines.length) {
      setError('comment-error', '请至少填写一条有内容的话术（只有「置顶」没有内容的行会被丢弃）');
      setStatus('comment-status', '');
      return;
    }
    const d = await api('/api/comment/start', {
      identity: ident(),
      accountId: accountId(),
      config: {
        // 逐条置顶：行首写「置顶 」即该条置顶，前缀在发送前剥掉（只有带前缀的行生效）
        messages: rawLines.map(s => {
          const m = s.match(/^置顶\s+(.*)$/);
          return m && m[1].trim() ? { content: m[1].trim(), pinTop: true } : { content: s };
        }),
        random: $('comment-random').checked,
        extraSpaces: $('comment-spaces').checked,
        scheduler: { interval: Number($('comment-interval').value) || 5000 },
      },
    });
    if (!d.ok) { setError('comment-error', d.error); setStatus('comment-status', ''); return; }
    clearDirty('comment');
    setStatus('comment-status', '自动发言已启动', 'ok');
  };
  $('btn-comment-stop').onclick = async () => {
    if (!requireActiveIdentity('comment-error', 'comment-status')) return;
    const d = await api('/api/task/stop', { identity: ident(), accountId: accountId(), type: 'comment' });
    setStatus('comment-status', d.ok ? '已停止自动发言' : ''); if (!d.ok) setError('comment-error', d.error);
  };
  $('btn-batch-send').onclick = async () => {
    if (!requireActiveIdentity('comment-error', 'comment-status')) return;
    const batchLines = lines($('batch-messages').value);
    if (!batchLines.length) { setError('comment-error', '请先填写要发送的内容（每行一条）'); return; }
    setError('comment-error', ''); setStatus('comment-status', '批量发送中…');
    const d = await api('/api/comment/send', { identity: ident(), accountId: accountId(), messages: batchLines, count: Number($('batch-count').value) || 1 });
    if (!d.ok) {
      // 未确认 ≠ 失败也 ≠ 已发送：必须显示成待人工核查
      if (d.code === 'SEND_UNCONFIRMED' || /未确认/.test(d.error || '')) {
        setError('comment-error', '待人工核查：' + d.error);
        setStatus('comment-status', '发送结果未确认，请到中控台核对', 'warn');
        return;
      }
      setError('comment-error', d.error); setStatus('comment-status', ''); return;
    }
    setStatus('comment-status', `已发送 ${d.data?.sent ?? 0} 条`, 'ok');
  };

  // ---- ④ 评论监听 ----
  $('btn-listener-start').onclick = async () => {
    if (!requireActiveIdentity('listener-error', 'listener-status')) return;
    setError('listener-error', ''); setStatus('listener-status', '启动中…');
    const d = await api('/api/listener/start', { identity: ident(), accountId: accountId(), config: { source: $('listener-source').value } });
    if (!d.ok) { setError('listener-error', d.error); setStatus('listener-status', ''); return; }
    setStatus('listener-status', `监听已启动（${d.data?.source}）`, 'ok');
  };
  $('btn-listener-stop').onclick = async () => {
    if (!requireActiveIdentity('listener-error', 'listener-status')) return;
    const d = await api('/api/task/stop', { identity: ident(), accountId: accountId(), type: 'listener' });
    setStatus('listener-status', d.ok ? '监听已停止' : ''); if (!d.ok) setError('listener-error', d.error);
  };
  $('btn-listener-reply').onclick = async () => {
    const content = ($('listener-reply').value || '').trim();
    if (!content) return;
    if (!requireActiveIdentity('listener-error', 'listener-status')) return;
    setError('listener-error', '');
    const d = await api('/api/listener/reply', { identity: ident(), accountId: accountId(), content });
    if (!d.ok) {
      if (d.code === 'SEND_UNCONFIRMED' || /未确认/.test(d.error || '')) {
        setError('listener-error', '待人工核查：' + d.error);
        setStatus('listener-status', '回复结果未确认，请到中控台核对', 'warn');
        return;
      }
      setError('listener-error', d.error);
      setStatus('listener-status', '');
      return;
    }
    setStatus('listener-status', '回复已发送', 'ok');
  };

