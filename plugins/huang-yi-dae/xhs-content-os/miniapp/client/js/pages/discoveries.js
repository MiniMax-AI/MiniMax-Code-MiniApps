import { createEl, makeButton } from '../core/state.js';
import { fetchWithRecovery } from '../core/api.js';
import { showToast } from '../core/ui.js';
import { loadMaterials } from './materials.js';
import { validateDiscoveryBatch, safeSample } from '../core/contracts.js';
import { describeFailure, recordClientDiagnostic } from '../core/diagnostics.js';
import { finishProgress, startProgress } from '../core/progress.js';

let batches = [];

function candidateRow(batch, candidate) {
  const row = createEl('article', 'discovery-candidate');
  row.appendChild(createEl('h3', '', candidate.title));
  const meta = [candidate.source, candidate.published_at, candidate.engagement].filter(Boolean).join(' · ');
  if (meta) row.appendChild(createEl('span', 'material-row-meta', meta));
  if (candidate.summary) row.appendChild(createEl('p', '', candidate.summary));
  const link = createEl('a', 'provenance-link', candidate.url);
  link.href = candidate.url;
  link.target = '_blank';
  link.rel = 'noreferrer noopener';
  row.appendChild(link);
  const collect = makeButton(candidate.collected_material_id ? '已收集' : '收集到素材库', 'button quiet', {}, async () => {
    collect.disabled = true;
    try {
      const response = await fetchWithRecovery('/api/discoveries/' + encodeURIComponent(batch.id) + '/collect', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ candidateId: candidate.id }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
      candidate.collected_material_id = payload.material.item_id;
      collect.textContent = '已收集';
      showToast('候选已收集到素材库');
      await loadMaterials();
    } catch (error) {
      collect.disabled = false;
      recordClientDiagnostic({ level: 'error', event: 'discovery.collect_failed', code: error && error.code ? error.code : 'COLLECT_FAILED', message: error && error.message ? error.message : String(error || ''), stage: '/api/discoveries/collect' });
      showToast('收集失败：' + describeFailure(error, '这条候选没能收入素材库，候选本身已保留，可以再点一次。'), true);
    }
  });
  collect.disabled = Boolean(candidate.collected_material_id);
  row.appendChild(collect);
  return row;
}

export function renderDiscoveries() {
  const batch = batches[0];
  const status = document.getElementById('discovery-status');
  const list = document.getElementById('discovery-candidates');
  if (!batch) {
    status.textContent = '搜索需要宿主授权插件。当前未接入真实搜索提供方，不会生成候选。';
    list.replaceChildren();
    return;
  }
  status.textContent = batch.message || (batch.status === 'ready' ? '找到 ' + batch.candidates.length + ' 条候选，只有点「收集」才会入库。' : '');
  list.replaceChildren(...batch.candidates.map((candidate) => candidateRow(batch, candidate)));
}

export async function loadDiscoveries() {
  try {
    const response = await fetchWithRecovery('/api/discoveries', { cache: 'no-store' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    batches = Array.isArray(payload.batches) ? payload.batches : [];
    renderDiscoveries();
  } catch (error) {
    recordClientDiagnostic({ level: 'error', event: 'discovery.list_failed', code: error && error.code ? error.code : 'LIST_FAILED', message: error && error.message ? error.message : String(error || ''), stage: '/api/discoveries' });
    showToast('候选读取失败：' + describeFailure(error, '已有的候选列表还在，可以稍后重试。'), true);
  }
}

export async function searchDiscoveries(event) {
  event.preventDefault();
  const startedAt = performance.now();
  const topic = document.getElementById('discovery-topic').value.trim();
  const timeRange = document.getElementById('discovery-range').value;
  const consent = document.getElementById('discovery-consent').checked;
  if (!topic) { showToast('请先填写主题。', true); return; }
  if (!consent) { showToast('请先确认授权外部搜索。', true); return; }
  const button = document.getElementById('discovery-search');
  button.disabled = true;
  button.textContent = '正在搜索…';
  startProgress('discovery-progress', '正在检索「' + topic + '」…');
  try {
    const response = await fetchWithRecovery('/api/discoveries', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ topic, timeRange, requestId: 'web-' + Date.now().toString(36) }),
    }, { timeoutMs: 90000 });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    const batch = payload.batch;
    const contract = validateDiscoveryBatch(batch);
    if (!contract.ok) {
      recordClientDiagnostic({ level: 'error', event: 'discovery.result_invalid', code: 'SEARCH_RESULT_INVALID', message: '检索批次格式校验不通过：' + contract.issues.join(', '), issues: contract.issues, sample: safeSample(batch), stage: 'discovery.search', durationMs: performance.now() - startedAt });
    } else if (batch.skippedInvalid > 0) {
      recordClientDiagnostic({ level: 'warn', event: 'discovery.result_partial', code: batch.error || 'SEARCH_PARTIAL', message: batch.message || ('跳过 ' + batch.skippedInvalid + ' 条格式不完整的候选'), stage: 'discovery.search', durationMs: performance.now() - startedAt });
    }
    batches.unshift(batch);
    renderDiscoveries();
  } catch (error) {
    recordClientDiagnostic({ level: 'error', event: 'discovery.search_failed', code: error && error.code ? error.code : 'SEARCH_FAILED', message: error && error.message ? error.message : String(error || ''), stage: 'discovery.search', durationMs: performance.now() - startedAt });
    showToast('搜索失败：' + describeFailure(error, '这次没有完成检索，主题已保留，可以稍后重试。'), true);
  } finally {
    finishProgress('discovery-progress');
    button.disabled = false;
    button.textContent = '搜索近期案例';
  }
}

export function toggleDiscoveryPanel() {
  const form = document.getElementById('discovery-form');
  form.hidden = !form.hidden;
  document.getElementById('discovery-toggle').setAttribute('aria-expanded', String(!form.hidden));
  if (!form.hidden) {
    document.getElementById('discovery-topic').focus();
    void loadDiscoveries();
  }
}
