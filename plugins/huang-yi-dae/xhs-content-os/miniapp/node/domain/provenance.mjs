// 出处解析只在读取时进行：把条目的原始引用对应到素材库里的素材，不改写任何旧文件。
// 唯一匹配才保留实际引用；多条匹配一律标为歧义，不凭同名或同链接合并。

const MATERIAL_PATH_RE = /(?:^|[\\/])15_Materials[\\/](MAT-\d{8}-\d{3})_[^\\/]*\.md$/i;
const MATERIAL_ID_TEXT_RE = /^MAT-\d{8}-\d{3}$/;
const URL_RE = /^https?:\/\//i;
const FILE_REF_RE = /(?:^|[\\/])[^\\/]+\.(?:md|txt)$/i;

export function referenceText(source) {
  if (typeof source === 'string') return source.trim();
  if (!source || typeof source !== 'object') return '';
  const candidate = source.material_id || source.path || source.url || source.source_ref || source.name || source.title;
  return typeof candidate === 'string' ? candidate.trim() : '';
}

function resolvedEntry(ref, kind, material) {
  return {
    ref,
    kind,
    status: 'resolved',
    material_id: material.item_id,
    material_title: material.title,
    material_file_path: material.file_path,
    material_source: material.source || '',
    material_url: URL_RE.test(material.source_ref || '') ? material.source_ref : '',
    material_archived: material.archived === true,
    candidates: [],
    message: '',
  };
}

function unresolvedEntry(ref, kind, status, message, candidates = []) {
  return {
    ref,
    kind,
    status,
    material_id: '',
    material_title: '',
    material_file_path: '',
    material_source: '',
    material_url: '',
    material_archived: false,
    candidates,
    message,
  };
}

function resolveById(ref, materialId, materials) {
  const found = materials.find((material) => material.item_id === materialId);
  if (found) return resolvedEntry(ref, 'material', found);
  return unresolvedEntry(ref, 'material', 'missing', '来源素材已不在素材库。');
}

export function resolveReference(source, materials) {
  const ref = referenceText(source);
  const explicitId = source && typeof source === 'object' && typeof source.material_id === 'string'
    ? source.material_id.trim()
    : (MATERIAL_ID_TEXT_RE.test(ref) ? ref : '');
  if (explicitId) return resolveById(ref, explicitId, materials);

  const pathMatch = ref.match(MATERIAL_PATH_RE);
  if (pathMatch) return resolveById(ref, pathMatch[1], materials);

  if (URL_RE.test(ref)) {
    const matches = materials.filter((material) => material.source_ref === ref
      || (Array.isArray(material.source_refs) && material.source_refs.includes(ref))
      || material.source === ref);
    if (matches.length === 1) return resolvedEntry(ref, 'link', matches[0]);
    if (matches.length > 1) {
      return unresolvedEntry(ref, 'link', 'ambiguous', `有 ${matches.length} 条素材使用同一链接，未自动合并。`, matches.map((material) => material.item_id));
    }
    return unresolvedEntry(ref, 'link', 'external', '外部链接，素材库里没有对应记录。');
  }

  if (!ref) return unresolvedEntry(ref, 'unknown', 'external', '来源记录为空。');
  if (ref.startsWith('text:')) return unresolvedEntry(ref, 'text', 'external', '直接录入的文字，没有素材出处。');

  if (FILE_REF_RE.test(ref)) {
    const matches = materials.filter((material) => material.file === ref || material.source_name === ref);
    if (matches.length === 1) return resolvedEntry(ref, 'file', matches[0]);
    if (matches.length > 1) {
      return unresolvedEntry(ref, 'file', 'ambiguous', `有 ${matches.length} 条素材同名，未自动合并。`, matches.map((material) => material.item_id));
    }
    return unresolvedEntry(ref, 'file', 'missing', '来源文件已不在素材库。');
  }

  return unresolvedEntry(ref, 'text', 'external', '没有可定位的素材记录。');
}

// 显式 material_ids 优先，其次是旧的 source_refs。同一条素材只出现一次。
export function resolveItemProvenance(item, materials) {
  const entries = [];
  const seen = new Set();
  const push = (source) => {
    const entry = resolveReference(source, materials);
    const key = entry.status === 'resolved' ? `id:${entry.material_id}` : `ref:${entry.kind}:${entry.ref}`;
    if (seen.has(key)) return;
    seen.add(key);
    entries.push(entry);
  };
  for (const materialId of Array.isArray(item.material_ids) ? item.material_ids : []) push({ material_id: materialId });
  for (const source of Array.isArray(item.source_refs) ? item.source_refs : []) push(source);
  return entries;
}

// 素材一侧的反向引用：只列出能唯一对应到该素材的灵感，歧义和缺失不计入。
export function collectIdeaRefs(items, materialId) {
  const refs = [];
  for (const item of items) {
    const provenance = Array.isArray(item.provenance) ? item.provenance : [];
    if (!provenance.some((entry) => entry.status === 'resolved' && entry.material_id === materialId)) continue;
    refs.push({
      idea_id: item.item_id,
      title: item.title,
      excerpt: typeof item.excerpt === 'string' ? item.excerpt : '',
      own_words: typeof item.summary === 'string' ? item.summary : '',
      created: item.created || '',
      detail_url: item.detail_url || `/items/${item.item_id}`,
    });
  }
  return refs;
}
