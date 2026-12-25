import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { APP_VERSION } from '../version.mjs';
import { writeTextAtomic } from '../lib/atomic-write.mjs';
import { readJsonBody, readRequestBody, sendJson } from '../lib/http-json.mjs';
import {
  XHS_OS_DIR,
  readProjectSettings,
  rootsFromWorkspaceRoot,
  saveProjectSettings,
  saveWorkspaceIndex,
  validateWorkspaceRoot,
} from '../lib/xhs-os-store.mjs';
import { normalizeCopilotState, readCopilotState, writeCopilotState } from '../domain/copilot.mjs';
import { deleteDraft, readDraft, writeDraft } from '../domain/drafts.mjs';
import {
  WORKSPACE_FILES,
  activateItem,
  adoptItem,
  createInspiration,
  createConflictCopy,
  ensureWorkspace,
  findItem,
  readItems,
  readWorkspace,
  saveWorkspaceFile,
  updateItemContent,
  updateItemFeatured,
  updateItemFormat,
  updateItemStage,
  updateItemStatus,
} from '../domain/items.mjs';
import { captureMaterial, clipMaterialBody, createIdeaPoint, downloadMaterialAssets, downloadMaterialMedia, findMaterial, importMaterialBody, readMaterialAsset, readMaterialIndex, readMaterials, updateMaterialFlags, updateMaterialMeta } from '../domain/materials.mjs';
import { readIdeaHistory } from '../domain/history.mjs';
import { readComposition, saveComposition } from '../domain/composition.mjs';
import { applyDiscussionMessage, createCase, listCases, readCase, readCaseHistory, restoreCaseDraft, saveCaseDraft, updateCaseOpening, updateCaseProduction } from '../domain/cases.mjs';
import { appendInterviewTurn, applyInterviewDraft, readInterview, saveInterview } from '../domain/interview.mjs';
import { createCaseReview, decideCaseReview, listCaseReviews } from '../domain/reviews.mjs';
import { approveSampleGroup, calibrateCaseNarrationTiming, prepareCasePreview, prepareSampleGroup, prepareStyleComparison, readCaseVideoAsset, readCaseVideoPlan, recordCasePreview, recordSampleImage, recordStyleComparisonImage, redoSampleImage, retryStyleComparisonImage, cancelCaseRender, finalizeCaseRender, prepareCaseRender, recordCaseRenderChunk, saveCaseVideoPlan, selectCaseRender, updateCaseEffectCue, updateCaseMusicCue, updateCaseNarration } from '../domain/case-video.mjs';
import { checkPublication, preparePublication, updatePublication } from '../domain/publication.mjs';
import { CARD_IMAGE_MAX_BYTES, finalizeCaseCardExport, readCaseCardImage, readCaseCards, saveCaseCardImage, saveCaseCards } from '../domain/case-cards.mjs';
import { collectDiscoveryCandidate, createDiscoveryBatch, listDiscoveryBatches, refreshDiscoveryIdeas } from '../domain/discoveries.mjs';
import { collectIdeaRefs, resolveItemProvenance } from '../domain/provenance.mjs';
import { findSkill, readSkills } from '../domain/skills.mjs';
import { adoptSopSection, findStyleExamples, listAudioExperiences, listLibrarySources, readSop, readSopRevision, registerLibrarySource, rollbackSop, submitSopLesson, updateLibrarySource } from '../domain/library.mjs';
import { VIDEO_ARTIFACT_LIMIT, readVideo, saveVideo, updateVideoStatus } from '../domain/video.mjs';
import { listDiagnostics, recordDiagnostic, recordDiagnostics } from '../lib/diagnostics.mjs';
import { readFileBaseline } from '../lib/file-baseline.mjs';
import { SearchIndexService } from '../domain/search-index.mjs';

// 出处解析在读取时附加，不写回条目文件；条目目录与素材索引并行读取，减少串行 IO 等待。
async function readItemsWithProvenance(itemRoot, materialRoot) {
  const [items, index] = await Promise.all([readItems(itemRoot), readMaterialIndex(materialRoot)]);
  return items.map((item) => ({ ...item, provenance: resolveItemProvenance(item, index) }));
}

export async function handleApiRequest(request, response, url, runtimeState) {
  const { roots, context } = runtimeState;
  const { itemRoot, materialRoot, projectRoot, skillRoot } = roots;

  if (request.method === 'GET' && url.pathname === '/api/routes') {
    sendJson(response, 200, {
      version: APP_VERSION,
      routes: {
        static_assets: 'GET /app/*',
        list: 'GET /api/items',
        search: 'GET /api/search',
        create_inspiration: 'POST /api/items',
        detail: 'GET /api/items/:id',
        item_history: 'GET /api/items/:id/history',
        materials: 'GET /api/materials',
        material_detail: 'GET /api/materials/:id',
        create_idea_point: 'POST /api/materials/:id/idea-points',
        update_material_flags: 'PATCH /api/materials/:id/flags',
        update_material_meta: 'PATCH /api/materials/:id/meta',
        import_material_body: 'POST /api/materials/:id/body',
        clip_material_body: 'POST /api/materials/:id/clip',
        download_material_assets: 'POST /api/materials/:id/assets',
        download_material_media: 'POST /api/materials/:id/media',
        material_asset: 'GET /api/materials/:id/assets/:file',
        update_stage: 'PATCH /api/items/:id/stage',
        workspace: 'GET /api/items/:id/workspace',
        save_workspace_file: 'PUT /api/items/:id/workspace/:file',
        activate: 'POST /api/items/:id/activate',
        update_status: 'PATCH /api/items/:id/status',
        update_featured: 'PATCH /api/items/:id/featured',
        adopt_item: 'POST /api/items/:id/adopt',
        update_content: 'PUT /api/items/:id/content',
        update_format: 'PATCH /api/items/:id/format',
        video: 'GET /api/items/:id/video',
        save_video: 'PUT /api/items/:id/video',
        update_video_status: 'PATCH /api/items/:id/video/status',
        video_artifact: 'GET /api/items/:id/video/artifact',
        save_video_artifact: 'PUT /api/items/:id/video/artifact',
        workspace_root: 'GET /api/workspace-root',
        save_workspace_root: 'PUT /api/workspace-root',
        project_settings: 'GET /api/project-settings',
        save_project_settings: 'PUT /api/project-settings',
        library_sources: 'GET/POST /api/library/sources',
        update_library_source: 'PATCH /api/library/sources/:id',
        style_examples: 'GET /api/library/style-examples',
        skills: 'GET /api/skills',
        skill_detail: 'GET /api/skills/:id',
        composition: 'GET/PUT /api/composition',
        cases: 'GET/POST /api/cases',
        case_detail: 'GET /api/cases/:id',
        case_video: 'GET/PUT /api/cases/:id/video',
        style_comparison: 'POST /api/cases/:id/video/comparisons',
        style_comparison_image: 'PUT /api/cases/:id/video/comparisons/:styleId',
        retry_style_comparison_image: 'POST /api/cases/:id/video/comparisons/:styleId/retry',
        case_video_asset: 'GET /api/cases/:id/video/assets/:kind/:file',
        sample_group: 'POST /api/cases/:id/video/samples',
        sample_image: 'PUT /api/cases/:id/video/samples/:sceneId',
        redo_sample_image: 'POST /api/cases/:id/video/samples/:sceneId/redo',
        approve_sample_group: 'POST /api/cases/:id/video/samples/approve',
        prepare_preview: 'POST /api/cases/:id/video/previews',
        record_preview: 'PUT /api/cases/:id/video/previews/:previewId',
        narration_segment: 'PUT /api/cases/:id/video/audio/narration',
        narration_timing: 'PUT /api/cases/:id/video/audio/timing',
        music_cue: 'PUT /api/cases/:id/video/audio/music',
        effect_cue: 'PUT /api/cases/:id/video/audio/effects',
        audio_experiences: 'GET /api/library/audio-experiences',
        sop: 'GET /api/library/sop',
        sop_revision: 'GET /api/library/sop/revisions/:revision',
        sop_lessons: 'POST /api/library/lessons',
        sop_section_adopt: 'POST /api/library/sop/sections/:sectionId/adopt',
        sop_rollback: 'POST /api/library/sop/rollback',
        case_renders: 'POST /api/cases/:id/video/renders',
        case_render_chunk: 'POST /api/cases/:id/video/renders/:renderId/chunks',
        case_render_finalize: 'POST /api/cases/:id/video/renders/:renderId/finalize',
        case_render_cancel: 'POST /api/cases/:id/video/renders/:renderId/cancel',
        case_render_select: 'POST /api/cases/:id/video/renders/:renderId/select',
        conflict_copy: 'POST /api/items/:id/conflict-copy',
        save_case_draft: 'PUT /api/cases/:id/draft',
        update_case_opening: 'PATCH /api/cases/:id/opening',
        update_case_production: 'PATCH /api/cases/:id/production',
        case_reviews: 'GET/POST /api/cases/:id/reviews',
        case_review_decision: 'POST /api/cases/:id/reviews/:rid/decision',
        apply_discussion_message: 'POST /api/cases/:id/discussion/apply',
        prepare_publication: 'POST /api/cases/:id/publication/prepare',
        update_publication: 'PATCH /api/cases/:id/publication',
        check_publication: 'POST /api/cases/:id/publication/check',
        case_cards: 'GET/PUT /api/cases/:id/cards',
        case_card_image: 'GET/PUT /api/cases/:id/cards/images/:file',
        case_cards_export_finalize: 'POST /api/cases/:id/cards/export/finalize',
        case_history: 'GET /api/cases/:id/history',
        restore_case_draft: 'POST /api/cases/:id/history/restore',
        discoveries: 'GET/POST /api/discoveries',
        diagnostics: 'GET/POST /api/diagnostics',
        refresh_discoveries: 'POST /api/discoveries/refresh',
        collect_discovery: 'POST /api/discoveries/:id/collect',
        copilot: 'GET /api/copilot',
        save_copilot: 'PUT /api/copilot',
        drafts: 'GET/PUT/DELETE /api/drafts',
      },
      item_fields: ['item_id', 'kind', 'title', 'status', 'stage', 'featured', 'origin', 'adopted', 'summary', 'excerpt', 'excerpt_occurrence', 'excerpt_before', 'excerpt_after', 'version', 'capture_request_id', 'material_ids', 'source_refs', 'provenance', 'merged_from', 'next_action', 'file_path', 'detail_url', 'workspace_path', 'workspace_url'],
      material_fields: ['item_id', 'kind', 'title', 'status', 'source', 'content_type', 'favorite', 'archived', 'body_status', 'body_source', 'body_updated', 'cover_asset', 'cover_url', 'media_kind', 'media_url', 'media_asset', 'media_status', 'source_type', 'source_name', 'source_ref', 'source_refs', 'file_path', 'created', 'updated'],
      workspace_files: WORKSPACE_FILES,
      xhs_os_dir: XHS_OS_DIR,
    });
    return true;
  }

  if (request.method === 'GET' && url.pathname === '/api/search') {
    const query = url.searchParams.get('q') || '';
    const kind = url.searchParams.get('kind') || 'all';
    if (!['all', 'item', 'workspace', 'material'].includes(kind)) throw new Error('invalid_search_query');
    const payload = await runtimeState.searchIndex.search(query, { kind, limit: Number(url.searchParams.get('limit')) });
    sendJson(response, 200, payload);
    return true;
  }

  if (request.method === 'GET' && url.pathname === '/api/items') {
    const items = await readItemsWithProvenance(itemRoot, materialRoot);
    sendJson(response, 200, { items, count: items.length, source: '10_Items' });
    return true;
  }
  const historyMatch = url.pathname.match(/^\/api\/items\/([^/]+)\/history$/);
  if (request.method === 'GET' && historyMatch) {
    // 先确认条目属于当前项目，再解析历史索引。
    const item = await findItem(itemRoot, decodeURIComponent(historyMatch[1]));
    sendJson(response, 200, { item_id: item.item_id, version: Number.isInteger(item.version) ? item.version : 1, versions: await readIdeaHistory(roots.workspaceRoot, item.item_id) });
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/api/items') {
    const body = await readJsonBody(request, 8_000_000);
    sendJson(response, 200, await createInspiration(itemRoot, body));
    return true;
  }
  const detailMatch = url.pathname.match(/^\/api\/items\/([^/]+)$/);
  if (request.method === 'GET' && detailMatch) {
    const allItems = await readItemsWithProvenance(itemRoot, materialRoot);
    const item = allItems.find((entry) => entry.item_id === decodeURIComponent(detailMatch[1]));
    if (!item) throw new Error('item_not_found');
    const materialIds = new Set(item.provenance.filter((entry) => entry.status === 'resolved').map((entry) => entry.material_id));
    const relatedItems = allItems.filter((entry) => entry.item_id !== item.item_id
      && entry.provenance.some((ref) => ref.status === 'resolved' && materialIds.has(ref.material_id)))
      .map((entry) => ({ item_id: entry.item_id, title: entry.title, summary: entry.summary || '', detail_url: entry.detail_url }));
    const base = await readFileBaseline(join(itemRoot, item.file));
    sendJson(response, 200, { item: { ...item, baseHash: base.hash, related_items: relatedItems } });
    return true;
  }

  if (request.method === 'GET' && url.pathname === '/api/materials') {
    const items = await readMaterials(materialRoot);
    sendJson(response, 200, { items, count: items.length, source: '15_Materials' });
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/api/materials') {
    const body = await readJsonBody(request, 8_000_000);
    sendJson(response, 200, await captureMaterial(materialRoot, itemRoot, roots.workspaceRoot, body));
    return true;
  }
  const materialDetailMatch = url.pathname.match(/^\/api\/materials\/([^/]+)$/);
  if (request.method === 'GET' && materialDetailMatch) {
    const [item, ideas] = await Promise.all([
      findMaterial(materialRoot, decodeURIComponent(materialDetailMatch[1])),
      readItemsWithProvenance(itemRoot, materialRoot),
    ]);
    sendJson(response, 200, { item, idea_refs: collectIdeaRefs(ideas, item.item_id) });
    return true;
  }
  const ideaPointMatch = url.pathname.match(/^\/api\/materials\/([^/]+)\/idea-points$/);
  if (request.method === 'POST' && ideaPointMatch) {
    const body = await readJsonBody(request);
    sendJson(response, 200, { item: await createIdeaPoint(itemRoot, materialRoot, decodeURIComponent(ideaPointMatch[1]), body) });
    return true;
  }
  const materialFlagsMatch = url.pathname.match(/^\/api\/materials\/([^/]+)\/flags$/);
  if (request.method === 'PATCH' && materialFlagsMatch) {
    const body = await readJsonBody(request);
    sendJson(response, 200, { item: await updateMaterialFlags(materialRoot, decodeURIComponent(materialFlagsMatch[1]), body) });
    return true;
  }
  const materialBodyMatch = url.pathname.match(/^\/api\/materials\/([^/]+)\/body$/);
  if (request.method === 'POST' && materialBodyMatch) {
    const body = await readJsonBody(request, 8_000_000);
    sendJson(response, 200, { item: await importMaterialBody(materialRoot, decodeURIComponent(materialBodyMatch[1]), body) });
    return true;
  }
  const materialClipMatch = url.pathname.match(/^\/api\/materials\/([^/]+)\/clip$/);
  if (request.method === 'POST' && materialClipMatch) {
    sendJson(response, 200, await clipMaterialBody(materialRoot, decodeURIComponent(materialClipMatch[1])));
    return true;
  }
  const materialAssetsMatch = url.pathname.match(/^\/api\/materials\/([^/]+)\/assets$/);
  if (request.method === 'POST' && materialAssetsMatch) {
    sendJson(response, 200, await downloadMaterialAssets(materialRoot, decodeURIComponent(materialAssetsMatch[1])));
    return true;
  }
  const materialMediaMatch = url.pathname.match(/^\/api\/materials\/([^/]+)\/media$/);
  if (request.method === 'POST' && materialMediaMatch) {
    sendJson(response, 200, await downloadMaterialMedia(materialRoot, decodeURIComponent(materialMediaMatch[1])));
    return true;
  }
  const materialAssetFileMatch = url.pathname.match(/^\/api\/materials\/([^/]+)\/assets\/([^/]+)$/);
  if (materialAssetFileMatch && request.method === 'GET') {
    const asset = await readMaterialAsset(materialRoot, decodeURIComponent(materialAssetFileMatch[1]), decodeURIComponent(materialAssetFileMatch[2]));
    response.writeHead(200, {
      'content-type': asset.contentType,
      'content-length': asset.buffer.length,
      'cache-control': 'private, max-age=3600',
    });
    response.end(asset.buffer);
    return true;
  }
  const materialMetaMatch = url.pathname.match(/^\/api\/materials\/([^/]+)\/meta$/);
  if (request.method === 'PATCH' && materialMetaMatch) {
    const body = await readJsonBody(request);
    sendJson(response, 200, { item: await updateMaterialMeta(materialRoot, decodeURIComponent(materialMetaMatch[1]), body) });
    return true;
  }

  const workspaceMatch = url.pathname.match(/^\/api\/items\/([^/]+)\/workspace\/([^/]+)$/);
  if (request.method === 'PUT' && workspaceMatch) {
    const itemId = decodeURIComponent(workspaceMatch[1]);
    const file = decodeURIComponent(workspaceMatch[2]);
    const item = await findItem(itemRoot, itemId);
    const body = await readJsonBody(request);
    const saved = await saveWorkspaceFile(projectRoot, itemId, item, file, body.content, body.baseHash, body.baseContent);
    sendJson(response, 200, saved);
    return true;
  }
  const workspaceGetMatch = url.pathname.match(/^\/api\/items\/([^/]+)\/workspace$/);
  if (request.method === 'GET' && workspaceGetMatch) {
    const itemId = decodeURIComponent(workspaceGetMatch[1]);
    await findItem(itemRoot, itemId);
    sendJson(response, 200, await readWorkspace(projectRoot, itemId));
    return true;
  }

  const conflictCopyMatch = url.pathname.match(/^\/api\/items\/([^/]+)\/conflict-copy$/);
  if (request.method === 'POST' && conflictCopyMatch) {
    const itemId = decodeURIComponent(conflictCopyMatch[1]);
    const item = await findItem(itemRoot, itemId);
    const body = await readJsonBody(request, 2_000_000);
    const copy = await createConflictCopy(projectRoot, itemId, item, body);
    sendJson(response, 200, { copy });
    return true;
  }

  const activateMatch = url.pathname.match(/^\/api\/items\/([^/]+)\/activate$/);
  if (request.method === 'POST' && activateMatch) {
    sendJson(response, 200, { item: await activateItem(itemRoot, projectRoot, decodeURIComponent(activateMatch[1])) });
    return true;
  }
  const statusMatch = url.pathname.match(/^\/api\/items\/([^/]+)\/status$/);
  if (request.method === 'PATCH' && statusMatch) {
    const body = await readJsonBody(request);
    sendJson(response, 200, { item: await updateItemStatus(itemRoot, projectRoot, decodeURIComponent(statusMatch[1]), body.status) });
    return true;
  }
  const stageMatch = url.pathname.match(/^\/api\/items\/([^/]+)\/stage$/);
  if (request.method === 'PATCH' && stageMatch) {
    const body = await readJsonBody(request);
    sendJson(response, 200, { item: await updateItemStage(itemRoot, projectRoot, decodeURIComponent(stageMatch[1]), body.stage) });
    return true;
  }
  const adoptMatch = url.pathname.match(/^\/api\/items\/([^/]+)\/adopt$/);
  if (request.method === 'POST' && adoptMatch) {
    sendJson(response, 200, { item: await adoptItem(itemRoot, decodeURIComponent(adoptMatch[1])) });
    return true;
  }
  const featuredMatch = url.pathname.match(/^\/api\/items\/([^/]+)\/featured$/);
  if (request.method === 'PATCH' && featuredMatch) {
    const body = await readJsonBody(request);
    sendJson(response, 200, { item: await updateItemFeatured(itemRoot, decodeURIComponent(featuredMatch[1]), body.featured) });
    return true;
  }
  const contentMatch = url.pathname.match(/^\/api\/items\/([^/]+)\/content$/);
  if (request.method === 'PUT' && contentMatch) {
    const body = await readJsonBody(request, 2_000_000);
    const saved = await updateItemContent(itemRoot, decodeURIComponent(contentMatch[1]), body.content, body.baseHash, body.baseContent);
    sendJson(response, 200, saved);
    return true;
  }
  const formatMatch = url.pathname.match(/^\/api\/items\/([^/]+)\/format$/);
  if (request.method === 'PATCH' && formatMatch) {
    const body = await readJsonBody(request);
    sendJson(response, 200, { item: await updateItemFormat(itemRoot, projectRoot, decodeURIComponent(formatMatch[1]), body.contentFormat) });
    return true;
  }

  const videoStatusMatch = url.pathname.match(/^\/api\/items\/([^/]+)\/video\/status$/);
  if (request.method === 'PATCH' && videoStatusMatch) {
    const itemId = decodeURIComponent(videoStatusMatch[1]);
    const item = await findItem(itemRoot, itemId);
    const body = await readJsonBody(request);
    sendJson(response, 200, { item_id: itemId, plan: await updateVideoStatus(projectRoot, itemId, item, body) });
    return true;
  }
  const videoMatch = url.pathname.match(/^\/api\/items\/([^/]+)\/video$/);
  if (request.method === 'GET' && videoMatch) {
    const itemId = decodeURIComponent(videoMatch[1]);
    const item = await findItem(itemRoot, itemId);
    sendJson(response, 200, await readVideo(projectRoot, itemId, item));
    return true;
  }
  if (request.method === 'PUT' && videoMatch) {
    const itemId = decodeURIComponent(videoMatch[1]);
    const item = await findItem(itemRoot, itemId);
    const body = await readJsonBody(request, 2_000_000);
    sendJson(response, 200, await saveVideo(projectRoot, itemId, item, body));
    return true;
  }
  const videoArtifactMatch = url.pathname.match(/^\/api\/items\/([^/]+)\/video\/artifact$/);
  if (videoArtifactMatch && request.method === 'PUT') {
    const itemId = decodeURIComponent(videoArtifactMatch[1]);
    const item = await findItem(itemRoot, itemId);
    const workspaceDir = await ensureWorkspace(projectRoot, itemId, item);
    const body = await readRequestBody(request, VIDEO_ARTIFACT_LIMIT);
    if (!body.length) throw new Error('invalid_video_artifact');
    await writeTextAtomic(join(workspaceDir, 'assets/video.webm'), body);
    sendJson(response, 200, { saved: true, bytes: body.length, artifact_url: `/api/items/${itemId}/video/artifact` });
    return true;
  }
  if (videoArtifactMatch && request.method === 'GET') {
    const itemId = decodeURIComponent(videoArtifactMatch[1]);
    await findItem(itemRoot, itemId);
    const artifactPath = join(projectRoot, itemId, 'assets/video.webm');
    if (!existsSync(artifactPath)) throw new Error('video_artifact_not_found');
    const body = await readFile(artifactPath);
    response.writeHead(200, { 'content-type': 'video/webm', 'content-length': body.length, 'cache-control': 'no-store' });
    response.end(body);
    return true;
  }

  if (request.method === 'GET' && url.pathname === '/api/workspace-root') {
    sendJson(response, 200, {
      workspace_root: roots.workspaceRoot,
      recent_roots: runtimeState.workspaceIndex.recentRoots,
      xhs_os_dir: XHS_OS_DIR,
      version: APP_VERSION,
    });
    return true;
  }
  if (request.method === 'PUT' && url.pathname === '/api/workspace-root') {
    const body = await readJsonBody(request);
    const workspaceRoot = await validateWorkspaceRoot(body.workspaceRoot);
    runtimeState.workspaceIndex = await saveWorkspaceIndex(context.dataDir, workspaceRoot);
    runtimeState.roots = rootsFromWorkspaceRoot(workspaceRoot);
    await runtimeState.searchIndex?.dispose();
    runtimeState.searchIndex = new SearchIndexService(workspaceRoot).startWatching();
    sendJson(response, 200, {
      workspace_root: workspaceRoot,
      recent_roots: runtimeState.workspaceIndex.recentRoots,
      xhs_os_dir: XHS_OS_DIR,
      version: APP_VERSION,
    });
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/api/project-settings') {
    sendJson(response, 200, { settings: await readProjectSettings(roots.workspaceRoot), xhs_os_dir: XHS_OS_DIR });
    return true;
  }
  if (request.method === 'PUT' && url.pathname === '/api/project-settings') {
    const body = await readJsonBody(request);
    sendJson(response, 200, { settings: await saveProjectSettings(roots.workspaceRoot, body), xhs_os_dir: XHS_OS_DIR });
    return true;
  }

  if (request.method === 'GET' && url.pathname === '/api/library/sources') {
    sendJson(response, 200, { sources: await listLibrarySources(roots.workspaceRoot) });
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/api/library/sources') {
    const body = await readJsonBody(request);
    sendJson(response, 200, { source: await registerLibrarySource(roots.workspaceRoot, body) });
    return true;
  }
  const librarySourceMatch = url.pathname.match(/^\/api\/library\/sources\/([^/]+)$/);
  if (request.method === 'PATCH' && librarySourceMatch) {
    const body = await readJsonBody(request);
    sendJson(response, 200, { source: await updateLibrarySource(roots.workspaceRoot, decodeURIComponent(librarySourceMatch[1]), body) });
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/api/library/style-examples') {
    sendJson(response, 200, { examples: await findStyleExamples(roots.workspaceRoot, projectRoot, skillRoot, { topic: url.searchParams.get('topic') || '' }) });
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/api/library/audio-experiences') {
    sendJson(response, 200, { experiences: await listAudioExperiences(roots.workspaceRoot, { trackId: url.searchParams.get('trackId') || '', kind: url.searchParams.get('kind') || '', context: url.searchParams.get('context') || '' }) });
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/api/library/sop') {
    sendJson(response, 200, await readSop(roots.workspaceRoot));
    return true;
  }
  const sopRevisionMatch = url.pathname.match(/^\/api\/library\/sop\/revisions\/([^/]+)$/);
  if (request.method === 'GET' && sopRevisionMatch) {
    sendJson(response, 200, { revision: await readSopRevision(roots.workspaceRoot, decodeURIComponent(sopRevisionMatch[1])) });
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/api/library/lessons') {
    const body = await readJsonBody(request);
    sendJson(response, 200, await submitSopLesson(roots.workspaceRoot, body));
    return true;
  }
  const sopAdoptMatch = url.pathname.match(/^\/api\/library\/sop\/sections\/([^/]+)\/adopt$/);
  if (request.method === 'POST' && sopAdoptMatch) {
    sendJson(response, 200, await adoptSopSection(roots.workspaceRoot, decodeURIComponent(sopAdoptMatch[1])));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/api/library/sop/rollback') {
    const body = await readJsonBody(request);
    sendJson(response, 200, await rollbackSop(roots.workspaceRoot, body?.revision));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/api/skills') {
    const skills = await readSkills(skillRoot);
    sendJson(response, 200, { skills: skills.map(({ content, ...skill }) => skill), count: skills.length, source: '.minimax/skills' });
    return true;
  }
  const skillMatch = url.pathname.match(/^\/api\/skills\/([^/]+)$/);
  if (request.method === 'GET' && skillMatch) {
    sendJson(response, 200, { skill: await findSkill(skillRoot, decodeURIComponent(skillMatch[1])) });
    return true;
  }

  if (request.method === 'GET' && url.pathname === '/api/cases') {
    sendJson(response, 200, { cases: await listCases(projectRoot) });
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/api/cases') {
    const body = await readJsonBody(request);
    sendJson(response, 200, await createCase(roots.workspaceRoot, itemRoot, materialRoot, projectRoot, body));
    return true;
  }
  const caseVideoMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/video$/);
  if (request.method === 'GET' && caseVideoMatch) {
    sendJson(response, 200, await readCaseVideoPlan(projectRoot, decodeURIComponent(caseVideoMatch[1])));
    return true;
  }
  if (request.method === 'PUT' && caseVideoMatch) {
    const body = await readJsonBody(request, 8_000_000);
    sendJson(response, 200, await saveCaseVideoPlan(projectRoot, decodeURIComponent(caseVideoMatch[1]), body));
    return true;
  }
  const comparisonMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/video\/comparisons$/);
  if (request.method === 'POST' && comparisonMatch) {
    const body = await readJsonBody(request);
    sendJson(response, 200, await prepareStyleComparison(projectRoot, decodeURIComponent(comparisonMatch[1]), body));
    return true;
  }
  const comparisonImageMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/video\/comparisons\/([^/]+)(\/retry)?$/);
  if ((request.method === 'PUT' || request.method === 'POST') && comparisonImageMatch) {
    const body = await readRequestBody(request, 10_000_000);
    if (!body.length) throw new Error('invalid_style_comparison_image');
    const result = comparisonImageMatch[3] ? await retryStyleComparisonImage(projectRoot, decodeURIComponent(comparisonImageMatch[1]), decodeURIComponent(comparisonImageMatch[2]), body) : await recordStyleComparisonImage(projectRoot, decodeURIComponent(comparisonImageMatch[1]), { styleId: decodeURIComponent(comparisonImageMatch[2]), image: body });
    sendJson(response, 200, result);
    return true;
  }
  const samplePrepareMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/video\/samples$/);
  if (request.method === 'POST' && samplePrepareMatch) {
    const body = await readJsonBody(request);
    sendJson(response, 200, await prepareSampleGroup(projectRoot, decodeURIComponent(samplePrepareMatch[1]), body));
    return true;
  }
  const sampleApproveMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/video\/samples\/approve$/);
  if (request.method === 'POST' && sampleApproveMatch) {
    const body = await readJsonBody(request);
    sendJson(response, 200, await approveSampleGroup(projectRoot, decodeURIComponent(sampleApproveMatch[1]), body));
    return true;
  }
  const sampleImageMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/video\/samples\/([^/]+)(\/redo)?$/);
  if ((request.method === 'PUT' || request.method === 'POST') && sampleImageMatch) {
    const body = await readRequestBody(request, 10_000_000);
    if (!body.length) throw new Error('invalid_sample_image');
    const result = sampleImageMatch[3] ? await redoSampleImage(projectRoot, decodeURIComponent(sampleImageMatch[1]), decodeURIComponent(sampleImageMatch[2]), body) : await recordSampleImage(projectRoot, decodeURIComponent(sampleImageMatch[1]), { sceneId: decodeURIComponent(sampleImageMatch[2]), image: body });
    sendJson(response, 200, result);
    return true;
  }
  const previewPrepareMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/video\/previews$/);
  if (request.method === 'POST' && previewPrepareMatch) {
    const body = await readJsonBody(request);
    sendJson(response, 200, await prepareCasePreview(projectRoot, decodeURIComponent(previewPrepareMatch[1]), body));
    return true;
  }
  const previewRecordMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/video\/previews\/([^/]+)$/);
  if (request.method === 'PUT' && previewRecordMatch) {
    const body = await readRequestBody(request, 50_000_000);
    if (!body.length) throw new Error('invalid_preview_video');
    sendJson(response, 200, await recordCasePreview(projectRoot, decodeURIComponent(previewRecordMatch[1]), { previewId: decodeURIComponent(previewRecordMatch[2]), video: body }));
    return true;
  }
  const narrationSegmentMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/video\/audio\/narration$/);
  if (request.method === 'PUT' && narrationSegmentMatch) {
    const body = await readJsonBody(request);
    sendJson(response, 200, await updateCaseNarration(projectRoot, decodeURIComponent(narrationSegmentMatch[1]), body));
    return true;
  }
  const narrationTimingMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/video\/audio\/timing$/);
  if (request.method === 'PUT' && narrationTimingMatch) {
    const body = await readJsonBody(request);
    sendJson(response, 200, await calibrateCaseNarrationTiming(projectRoot, decodeURIComponent(narrationTimingMatch[1]), body));
    return true;
  }
  const musicCueMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/video\/audio\/music$/);
  if (request.method === 'PUT' && musicCueMatch) {
    const body = await readJsonBody(request);
    sendJson(response, 200, await updateCaseMusicCue(roots.workspaceRoot, projectRoot, decodeURIComponent(musicCueMatch[1]), body));
    return true;
  }
  const effectCueMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/video\/audio\/effects$/);
  if (request.method === 'PUT' && effectCueMatch) {
    const body = await readJsonBody(request);
    sendJson(response, 200, await updateCaseEffectCue(roots.workspaceRoot, projectRoot, decodeURIComponent(effectCueMatch[1]), body));
    return true;
  }
  const renderPrepareMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/video\/renders$/);
  if (request.method === 'POST' && renderPrepareMatch) {
    const body = await readJsonBody(request);
    sendJson(response, 200, await prepareCaseRender(projectRoot, decodeURIComponent(renderPrepareMatch[1]), body));
    return true;
  }
  const renderChunkMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/video\/renders\/([^/]+)\/chunks$/);
  if (request.method === 'POST' && renderChunkMatch) {
    const body = await readRequestBody(request, 8_000_000);
    sendJson(response, 200, await recordCaseRenderChunk(projectRoot, decodeURIComponent(renderChunkMatch[1]), decodeURIComponent(renderChunkMatch[2]), { index: Number(url.searchParams.get('index')), chunk: body }));
    return true;
  }
  const renderFinalizeMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/video\/renders\/([^/]+)\/finalize$/);
  if (request.method === 'POST' && renderFinalizeMatch) {
    const body = await readJsonBody(request);
    sendJson(response, 200, await finalizeCaseRender(projectRoot, decodeURIComponent(renderFinalizeMatch[1]), decodeURIComponent(renderFinalizeMatch[2]), body));
    return true;
  }
  const renderCancelMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/video\/renders\/([^/]+)\/cancel$/);
  if (request.method === 'POST' && renderCancelMatch) {
    sendJson(response, 200, await cancelCaseRender(projectRoot, decodeURIComponent(renderCancelMatch[1]), decodeURIComponent(renderCancelMatch[2])));
    return true;
  }
  const renderSelectMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/video\/renders\/([^/]+)\/select$/);
  if (request.method === 'POST' && renderSelectMatch) {
    sendJson(response, 200, await selectCaseRender(projectRoot, decodeURIComponent(renderSelectMatch[1]), decodeURIComponent(renderSelectMatch[2])));
    return true;
  }
  const caseVideoAssetMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/video\/assets\/([^/]+)\/([^/]+)$/);
  if (request.method === 'GET' && caseVideoAssetMatch) {
    const asset = await readCaseVideoAsset(projectRoot, decodeURIComponent(caseVideoAssetMatch[1]), decodeURIComponent(caseVideoAssetMatch[2]), decodeURIComponent(caseVideoAssetMatch[3]));
    response.writeHead(200, { 'content-type': asset.contentType, 'content-length': asset.buffer.length, 'cache-control': 'private, max-age=3600' });
    response.end(asset.buffer);
    return true;
  }
  const interviewMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/interview$/);
  if (request.method === 'GET' && interviewMatch) {
    sendJson(response, 200, { interview: await readInterview(projectRoot, decodeURIComponent(interviewMatch[1])) });
    return true;
  }
  if (request.method === 'PUT' && interviewMatch) {
    const body = await readJsonBody(request, 2_000_000);
    sendJson(response, 200, { interview: await saveInterview(projectRoot, decodeURIComponent(interviewMatch[1]), body) });
    return true;
  }
  const interviewTurnsMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/interview\/turns$/);
  if (request.method === 'POST' && interviewTurnsMatch) {
    const body = await readJsonBody(request, 200_000);
    sendJson(response, 200, await appendInterviewTurn(projectRoot, decodeURIComponent(interviewTurnsMatch[1]), body));
    return true;
  }
  const interviewApplyMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/interview\/apply$/);
  if (request.method === 'POST' && interviewApplyMatch) {
    const body = await readJsonBody(request, 2_000_000);
    sendJson(response, 200, await applyInterviewDraft(roots.workspaceRoot, projectRoot, decodeURIComponent(interviewApplyMatch[1]), body));
    return true;
  }

  const caseMatch = url.pathname.match(/^\/api\/cases\/([^/]+)$/);
  if (request.method === 'GET' && caseMatch) {
    sendJson(response, 200, { case: await readCase(projectRoot, decodeURIComponent(caseMatch[1])) });
    return true;
  }
  const caseCardsMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/cards$/);
  if (request.method === 'GET' && caseCardsMatch) {
    sendJson(response, 200, { cards: await readCaseCards(projectRoot, decodeURIComponent(caseCardsMatch[1])) });
    return true;
  }
  if (request.method === 'PUT' && caseCardsMatch) {
    const body = await readJsonBody(request);
    sendJson(response, 200, await saveCaseCards(projectRoot, decodeURIComponent(caseCardsMatch[1]), body));
    return true;
  }
  const caseCardExportFinalizeMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/cards\/export\/finalize$/);
  if (request.method === 'POST' && caseCardExportFinalizeMatch) {
    const body = await readJsonBody(request);
    sendJson(response, 200, await finalizeCaseCardExport(projectRoot, decodeURIComponent(caseCardExportFinalizeMatch[1]), body));
    return true;
  }
  const caseCardImageMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/cards\/images\/([^/]+)$/);
  if (request.method === 'PUT' && caseCardImageMatch) {
    const body = await readRequestBody(request, CARD_IMAGE_MAX_BYTES);
    sendJson(response, 200, await saveCaseCardImage(projectRoot, decodeURIComponent(caseCardImageMatch[1]), decodeURIComponent(caseCardImageMatch[2]), body));
    return true;
  }
  if (request.method === 'GET' && caseCardImageMatch) {
    const asset = await readCaseCardImage(projectRoot, decodeURIComponent(caseCardImageMatch[1]), decodeURIComponent(caseCardImageMatch[2]));
    response.writeHead(200, { 'content-type': asset.contentType, 'content-length': asset.buffer.length, 'cache-control': 'no-store' });
    response.end(asset.buffer);
    return true;
  }
  const publicationCheckMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/publication\/check$/);
  if (request.method === 'POST' && publicationCheckMatch) {
    sendJson(response, 200, { case: await checkPublication(projectRoot, materialRoot, decodeURIComponent(publicationCheckMatch[1])) });
    return true;
  }
  const publicationPrepareMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/publication\/prepare$/);
  if (request.method === 'POST' && publicationPrepareMatch) {
    const body = await readJsonBody(request);
    sendJson(response, 200, { case: await preparePublication(projectRoot, decodeURIComponent(publicationPrepareMatch[1]), body) });
    return true;
  }
  const publicationMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/publication$/);
  if (request.method === 'PATCH' && publicationMatch) {
    const body = await readJsonBody(request, 8_000_000);
    sendJson(response, 200, { case: await updatePublication(projectRoot, decodeURIComponent(publicationMatch[1]), body) });
    return true;
  }
  const caseDiscussionMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/discussion\/apply$/);
  if (request.method === 'POST' && caseDiscussionMatch) {
    const body = await readJsonBody(request, 8_000_000);
    sendJson(response, 200, { case: await applyDiscussionMessage(roots.workspaceRoot, projectRoot, decodeURIComponent(caseDiscussionMatch[1]), body) });
    return true;
  }
  const caseReviewsMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/reviews$/);
  if (request.method === 'GET' && caseReviewsMatch) {
    sendJson(response, 200, { reviews: await listCaseReviews(projectRoot, decodeURIComponent(caseReviewsMatch[1])) });
    return true;
  }
  if (request.method === 'POST' && caseReviewsMatch) {
    const body = await readJsonBody(request, 8_000_000);
    sendJson(response, 200, { review: await createCaseReview(roots.workspaceRoot, projectRoot, decodeURIComponent(caseReviewsMatch[1]), body) });
    return true;
  }
  const caseReviewDecisionMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/reviews\/([^/]+)\/decision$/);
  if (request.method === 'POST' && caseReviewDecisionMatch) {
    const body = await readJsonBody(request);
    sendJson(response, 200, { review: await decideCaseReview(roots.workspaceRoot, projectRoot, decodeURIComponent(caseReviewDecisionMatch[1]), decodeURIComponent(caseReviewDecisionMatch[2]), body.decision) });
    return true;
  }
  const caseProductionMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/production$/);
  if (request.method === 'PATCH' && caseProductionMatch) {
    const body = await readJsonBody(request);
    sendJson(response, 200, { case: await updateCaseProduction(projectRoot, decodeURIComponent(caseProductionMatch[1]), body.production) });
    return true;
  }
  const caseOpeningMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/opening$/);
  if (request.method === 'PATCH' && caseOpeningMatch) {
    const body = await readJsonBody(request);
    sendJson(response, 200, { case: await updateCaseOpening(projectRoot, decodeURIComponent(caseOpeningMatch[1]), body.status) });
    return true;
  }
  const caseDraftMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/draft$/);
  if (request.method === 'PUT' && caseDraftMatch) {
    const body = await readJsonBody(request, 8_000_000);
    sendJson(response, 200, { case: await saveCaseDraft(roots.workspaceRoot, projectRoot, decodeURIComponent(caseDraftMatch[1]), body) });
    return true;
  }
  const caseHistoryMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/history$/);
  if (request.method === 'GET' && caseHistoryMatch) {
    sendJson(response, 200, await readCaseHistory(roots.workspaceRoot, projectRoot, decodeURIComponent(caseHistoryMatch[1])));
    return true;
  }
  const caseRestoreMatch = url.pathname.match(/^\/api\/cases\/([^/]+)\/history\/restore$/);
  if (request.method === 'POST' && caseRestoreMatch) {
    const body = await readJsonBody(request);
    sendJson(response, 200, { case: await restoreCaseDraft(roots.workspaceRoot, projectRoot, decodeURIComponent(caseRestoreMatch[1]), body.version) });
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/api/composition') {
    sendJson(response, 200, { composition: await readComposition(roots.workspaceRoot) });
    return true;
  }
  if (request.method === 'PUT' && url.pathname === '/api/composition') {
    const body = await readJsonBody(request);
    sendJson(response, 200, { composition: await saveComposition(roots.workspaceRoot, itemRoot, body) });
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/api/discoveries') {
    sendJson(response, 200, { batches: await listDiscoveryBatches(roots.workspaceRoot) });
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/api/discoveries') {
    const body = await readJsonBody(request);
    const startedAt = Date.now();
    const batch = await createDiscoveryBatch(roots.workspaceRoot, body);
    // 检索提供方未授权或返回异常时，把原因写进诊断日志，界面另有通俗说明。
    if (batch.status === 'unavailable' || batch.status === 'failed' || batch.skippedInvalid > 0) {
      await recordDiagnostic(roots.workspaceRoot, {
        level: batch.status === 'failed' ? 'error' : 'warn',
        event: batch.skippedInvalid > 0 ? 'discovery.result_partial' : 'discovery.unavailable',
        code: batch.error || 'search_unavailable',
        message: batch.message,
        stage: 'search',
        status: null,
        durationMs: Date.now() - startedAt,
        detail: batch.skippedInvalid > 0 ? '跳过 ' + batch.skippedInvalid + ' 条格式不完整的检索结果' : '',
      }, 'server').catch(() => {});
    }
    sendJson(response, 200, { batch });
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/api/diagnostics') {
    const data = await listDiagnostics(roots.workspaceRoot, {
      tail: url.searchParams.get('tail') || '',
      level: url.searchParams.get('level') || '',
      event: url.searchParams.get('event') || '',
      code: url.searchParams.get('code') || '',
    });
    sendJson(response, 200, data);
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/api/diagnostics') {
    const body = await readJsonBody(request, 64_000);
    const entries = Array.isArray(body?.entries) ? body.entries : (body && typeof body.entry === 'object' && body.entry ? [body.entry] : null);
    if (!entries) throw new Error('invalid_diagnostic');
    const recorded = await recordDiagnostics(roots.workspaceRoot, entries, 'client');
    try {
      context.logger.warn('miniapp.diagnostics.recorded', {
        count: recorded.length,
        events: recorded.slice(0, 3).map((entry) => entry.event),
        codes: recorded.slice(0, 3).map((entry) => entry.code).filter(Boolean),
      });
    } catch { /* 宿主 logger 不可用时仍保留文件日志 */ }
    sendJson(response, 200, { ok: true, count: recorded.length, ids: recorded.map((entry) => entry.event + '@' + entry.ts) });
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/api/discoveries/refresh') {
    sendJson(response, 200, await refreshDiscoveryIdeas());
    return true;
  }
  const discoveryCollectMatch = url.pathname.match(/^\/api\/discoveries\/([^/]+)\/collect$/);
  if (request.method === 'POST' && discoveryCollectMatch) {
    const body = await readJsonBody(request);
    sendJson(response, 200, await collectDiscoveryCandidate(roots.workspaceRoot, materialRoot, decodeURIComponent(discoveryCollectMatch[1]), body.candidateId));
    return true;
  }

  if (url.pathname === '/api/drafts') {
    const kind = url.searchParams.get('kind') || '';
    const itemId = url.searchParams.get('item_id') || '';
    const file = url.searchParams.get('file') || '';
    if (request.method === 'GET') {
      sendJson(response, 200, { value: await readDraft(context.dataDir, kind, itemId, file) });
      return true;
    }
    if (request.method === 'PUT') {
      const body = await readJsonBody(request, 8_000_000);
      sendJson(response, 200, await writeDraft(context.dataDir, kind, itemId, file, body.value));
      return true;
    }
    if (request.method === 'DELETE') {
      sendJson(response, 200, await deleteDraft(context.dataDir, kind, itemId, file));
      return true;
    }
  }

  if (request.method === 'GET' && url.pathname === '/api/copilot') {
    const itemId = url.searchParams.get('item_id') || '';
    sendJson(response, 200, await readCopilotState(context.dataDir, itemId));
    return true;
  }
  if (request.method === 'PUT' && url.pathname === '/api/copilot') {
    const itemId = url.searchParams.get('item_id') || '';
    const body = await readJsonBody(request, 8_000_000);
    const state = normalizeCopilotState(body);
    await writeCopilotState(context.dataDir, itemId, state);
    sendJson(response, 200, { saved: true, messages: state.messages.length });
    return true;
  }

  return false;
}
