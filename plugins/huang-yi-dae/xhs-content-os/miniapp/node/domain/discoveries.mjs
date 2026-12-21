import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { readJsonFile, writeTextAtomic } from '../lib/atomic-write.mjs';
import { itemLockKey, withScopedLock } from '../lib/locks.mjs';
import { xhsOsPaths } from '../lib/xhs-os-store.mjs';
import { createMaterialResult, findMaterial } from './materials.mjs';

export const DISCOVERY_TIME_RANGES = ['week', 'month', 'quarter', 'year'];
const STORE_VERSION = 1;

function storePath(workspaceRoot) {
  return join(xhsOsPaths(workspaceRoot).root, 'discoveries.json');
}

async function readStore(workspaceRoot) {
  const data = await readJsonFile(storePath(workspaceRoot), null);
  if (!data || typeof data !== 'object') return { version: STORE_VERSION, batches: [] };
  return { version: STORE_VERSION, batches: Array.isArray(data.batches) ? data.batches : [] };
}

async function writeStore(workspaceRoot, store) {
  await mkdir(dirname(storePath(workspaceRoot)), { recursive: true });
  await writeTextAtomic(storePath(workspaceRoot), JSON.stringify({ version: STORE_VERSION, batches: store.batches }, null, 2) + '\n');
}

function cleanCandidate(candidate, index) {
  if (!candidate || typeof candidate !== 'object') return null;
  const title = typeof candidate.title === 'string' ? candidate.title.trim() : '';
  const url = typeof candidate.url === 'string' ? candidate.url.trim() : '';
  if (!title || !/^https?:\/\//i.test(url)) return null;
  return {
    id: typeof candidate.id === 'string' && candidate.id ? candidate.id : 'cand-' + (index + 1),
    title: title.slice(0, 200),
    source: typeof candidate.source === 'string' ? candidate.source.slice(0, 200) : '',
    url,
    published_at: typeof candidate.publishedAt === 'string' ? candidate.publishedAt : '',
    engagement: typeof candidate.engagement === 'string' ? candidate.engagement.slice(0, 200) : '',
    summary: typeof candidate.summary === 'string' ? candidate.summary.slice(0, 2000) : '',
    opening: typeof candidate.opening === 'string' ? candidate.opening.slice(0, 2000) : '',
    structure: typeof candidate.structure === 'string' ? candidate.structure.slice(0, 2000) : '',
    demo: typeof candidate.demo === 'string' ? candidate.demo.slice(0, 2000) : '',
    collected_material_id: '',
  };
}

// 搜索提供方由宿主授权后注入。当前没有提供方时返回 unavailable，不生成假候选。
export async function createDiscoveryBatch(workspaceRoot, input, provider = null) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_discovery');
  const topic = typeof input.topic === 'string' ? input.topic.trim() : '';
  if (!topic || topic.length > 100) throw new Error('invalid_discovery');
  const timeRange = input.timeRange === undefined ? 'month' : input.timeRange;
  if (!DISCOVERY_TIME_RANGES.includes(timeRange)) throw new Error('invalid_discovery');
  const requestId = input.requestId === undefined ? '' : input.requestId;
  if (typeof requestId !== 'string' || (requestId && !/^[A-Za-z0-9_-]{1,100}$/.test(requestId))) throw new Error('invalid_discovery');

  return withScopedLock(itemLockKey(workspaceRoot, '__discoveries__'), async () => {
    const store = await readStore(workspaceRoot);
    if (requestId) {
      const replay = store.batches.find((batch) => batch.requestId === requestId);
      if (replay) return replay;
    }
    const batch = {
      id: 'DISC-' + Date.now() + '-' + randomUUID().slice(0, 8),
      requestId,
      topic,
      timeRange,
      status: 'unavailable',
      error: 'search_unavailable',
      message: '搜索能力未接入。请等待宿主授权插件后再试。',
      candidates: [],
      createdAt: new Date().toISOString(),
    };
    batch.skippedInvalid = 0;
    if (provider && typeof provider.search === 'function') {
      try {
        const result = await provider.search({ topic, timeRange });
        if (!result || typeof result !== 'object' || !Array.isArray(result.candidates)) {
          // 提供方返回的结构不对时不当成“没有结果”，明确记为格式失败并保留信息供诊断日志使用。
          batch.status = 'failed';
          batch.error = 'search_result_invalid';
          batch.message = '检索服务返回的结构不完整（缺少 candidates 列表），这次没有可展示的候选。';
          batch.skippedInvalid = 0;
        } else {
          const rawCandidates = result.candidates;
          batch.candidates = rawCandidates.map(cleanCandidate).filter(Boolean);
          batch.skippedInvalid = rawCandidates.length - batch.candidates.length;
          batch.status = batch.candidates.length ? 'ready' : 'empty';
          batch.error = batch.candidates.length ? '' : 'no_results';
          batch.message = batch.candidates.length
            ? (batch.skippedInvalid ? '有 ' + batch.skippedInvalid + ' 条结果格式不完整已跳过，其余 ' + batch.candidates.length + ' 条可收集。' : '')
            : '这次没有找到可用的近期案例。';
        }
      } catch (error) {
        batch.status = 'failed';
        batch.error = 'search_failed';
        batch.message = error instanceof Error ? error.message : '搜索失败，请稍后重试。';
      }
    }
    store.batches.unshift(batch);
    await writeStore(workspaceRoot, store);
    return batch;
  });
}

// 自动提炼需要宿主授权模型。当前未接入时明确失败，不改动任何已有发现条目。
export async function refreshDiscoveryIdeas() {
  return { ok: false, status: 'unavailable', error: 'generation_unavailable', message: '自动提炼能力未接入，已有列表保持不变。' };
}

export async function listDiscoveryBatches(workspaceRoot) {
  const store = await readStore(workspaceRoot);
  return store.batches;
}

// 只有用户明确选中候选才入库。收集时不再请求正文，只保存候选的来源与摘要。
export async function collectDiscoveryCandidate(workspaceRoot, materialRoot, batchId, candidateId) {
  return withScopedLock(itemLockKey(workspaceRoot, '__discoveries__'), async () => {
    const store = await readStore(workspaceRoot);
    const batch = store.batches.find((entry) => entry.id === batchId);
    if (!batch) throw new Error('discovery_not_found');
    const candidate = batch.candidates.find((entry) => entry.id === candidateId);
    if (!candidate) throw new Error('discovery_candidate_not_found');
    if (candidate.collected_material_id) {
      const material = await findMaterial(materialRoot, candidate.collected_material_id).catch(() => null);
      if (material) return { batch, candidate, material, duplicate: true };
    }
    const result = await createMaterialResult(materialRoot, {
      source_type: 'link',
      url: candidate.url,
      title: candidate.title,
      source_name: candidate.source || candidate.url,
      content: candidate.summary || candidate.opening || candidate.title,
      clip: false,
      requestId: 'discovery-' + batch.id + '-' + candidate.id,
    });
    candidate.collected_material_id = result.item.item_id;
    await writeStore(workspaceRoot, store);
    return { batch, candidate, material: result.item, duplicate: result.duplicate };
  });
}
