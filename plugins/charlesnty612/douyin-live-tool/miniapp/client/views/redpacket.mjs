// views/redpacket.mjs：红包投放（从 app.js 纯拆出）
  // ---- ⑧ 红包投放（不可撤回）----
  // 预览拿到一次性 token；投放必须带这个 token + 显式确认，二者缺一不可
  let rpToken = null;
  function renderRedPacket(rp) {
    const box = $('rp-preview');
    if (!rp) {
      // 没有预览态必须清空旧预览：否则切号后仍显示上一账号的金额/份数。
      if (box) box.textContent = '';
      rpToken = null;
      const send = $('btn-rp-send'); if (send) send.disabled = true;
      return;
    }
    if (rp.irreversible) {
      const el = $('rp-irreversible'); if (el) {
        el.hidden = false;
        el.textContent = '上次红包操作已发生不可逆动作（作废或投放已提交）：请到中控台人工核查当前红包状态，确认无误后点「我已核查」清除标记，再重新预览。';
      }
      $('btn-rp-send').disabled = true;
    } else {
      const el = $('rp-irreversible'); if (el) { el.hidden = true; el.textContent = ''; }
    }
    renderIrrevChip(rp.irreversible);
    if (box && rp.pending && rp.pending.length) {
      const it = rp.pending[rp.pending.length - 1];
      const e = it.expectation || {};
      box.textContent = '待确认：' + (e.identity || '（无身份）') + ' · ¥' + e.amount + ' × ' + (e.count ?? '?') + ' 份';
    }
  }
  $('btn-rp-preview').onclick = async () => {
    if (!requireActiveIdentity('rp-error', 'rp-status')) return;
    setError('rp-error', ''); setStatus('rp-status', '正在打开红包面板（只读）…');
    $('btn-rp-send').disabled = true; rpToken = null;
    const d = await api('/api/redpacket/preview', { identity: ident(), accountId: accountId() });
    if (!d.ok) {
      $('rp-preview').textContent = '';
      setError('rp-error', d.error); setStatus('rp-status', ''); return;
    }
    rpToken = d.data.token;
    $('rp-preview').textContent = '预览结果：' + (d.data.identity || '（无身份）') + ' · ¥' + d.data.amount + ' × ' + (d.data.count ?? '?') + ' 份。核对无误后选时长再点「确认投放」';
    // 金额必须可读才允许确认：服务端已拒绝 null 金额，这里再兜一层
    $('btn-rp-send').disabled = !(typeof d.data.amount === 'number' && d.data.amount > 0);
    setStatus('rp-status', '预览完成（尚未投放）：请核对金额与份数后再投放', 'warn');
  };
  $('btn-rp-send').onclick = async () => {
    if (!requireActiveIdentity('rp-error', 'rp-status')) return;
    if (!rpToken) { setError('rp-error', '请先预览，再确认投放'); return; }
    if (!confirm('确认投放红包？会先作废唯一一条「生效中」红包（多条无法唯一判定时会停止并交人工核对，不会全部撤掉），再投放预览的这一行。此操作不可撤回。')) return;
    // 第二次确认：作废与投放都即时提交且不可逆，只点一次不足以表达后果
    if (!confirm('再次确认：作废与投放一经提交都无法撤回，只能到中控台人工核查。现在真正提交投放？')) return;
    setError('rp-error', ''); setStatus('rp-status', '投放中…');
    // 不可逆操作：发请求前立即消耗 token 并禁用按钮，杜绝请求期间的二次点击/重复投放。
    const token = rpToken;
    rpToken = null;
    $('btn-rp-send').disabled = true;
    const d = await api('/api/redpacket/send', {
      identity: ident(), accountId: accountId(), token, duration: $('rp-duration').value, confirm: true,
    });
    if (!d.ok) { setError('rp-error', d.error); setStatus('rp-status', '投放未确认成功，请以中控台实际状态为准'); return; }
    setStatus('rp-status', '投放已提交流程完成：请到中控台核对红包状态' + (d.data?.irreversible ? '（本次包含不可逆操作）' : ''));
  };
  $('btn-rp-clear').onclick = async () => {
    setError('rp-error', ''); setStatus('rp-status', '清除中…');
    // 带身份：不可逆标记只属于某个身份，跨身份清除等于抹掉别人的警告
    const d = await api('/api/redpacket/clear-irreversible', { identity: ident(), accountId: accountId() });
    if (!d.ok) { setError('rp-error', d.error); setStatus('rp-status', ''); return; }
    setStatus('rp-status', '已清除不可逆标记', 'ok');
  };

  $('btn-refresh').onclick = async () => {
    const d = await api('/api/state');
    if (d.ok) applyState(d.data);
  };
