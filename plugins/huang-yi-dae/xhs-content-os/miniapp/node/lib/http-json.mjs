export async function readJsonBody(request, limit = 1_000_000) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new Error('body_too_large');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8') || '{}';
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('invalid_json');
  }
}

export async function readRequestBody(request, limit) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new Error('body_too_large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function sendJson(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

const NOT_FOUND_CODES = new Set([
  'item_not_found',
  'case_not_found',
  'case_history_not_found',
  'review_not_found',
  'publication_not_prepared',
  'skill_not_found',
  'material_not_found',
  'material_asset_not_found',
  'discovery_not_found',
  'discovery_candidate_not_found',
  'library_source_not_found',
  'sample_group_not_found',
  'preview_not_found',
  'style_comparison_not_found',
  'case_video_asset_not_found',
  'scene_not_found',
  'chapter_not_found',
  'music_cue_not_found',
  'render_not_found',
  'sop_revision_not_found',
  'sop_lesson_not_found',
  'effect_cue_not_found',
  'video_artifact_not_found',
  'case_card_image_not_found',
]);

const BAD_REQUEST_CODES = new Set([
  'invalid_item_id',
  'invalid_workspace_file',
  'invalid_content',
  'invalid_status',
  'invalid_featured',
  'invalid_skill_id',
  'invalid_copilot_state',
  'body_too_large',
  'invalid_json',
  'invalid_material_id',
  'invalid_material',
  'invalid_material_flags',
  'invalid_material_meta',
  'invalid_material_asset',
  'invalid_media_target',
  'invalid_discovery',
  'invalid_composition',
  'invalid_case',
  'invalid_case_id',
  'invalid_case_draft',
  'invalid_case_opening',
  'invalid_case_production',
  'invalid_review',
  'invalid_review_decision',
  'invalid_discussion_apply',
  'invalid_publication',
  'invalid_source_type',
  'invalid_url',
  'invalid_title',
  'invalid_description',
  'invalid_excerpt',
  'invalid_request_id',
  'invalid_body',
  'invalid_clip_target',
  'invalid_stage',
  'invalid_content_format',
  'invalid_video_plan',
  'invalid_case_video_plan',
  'invalid_case_video_code',
  'invalid_sample_group',
  'invalid_sample_image',
  'invalid_preview_range',
  'invalid_preview_video',
  'invalid_style_comparison',
  'invalid_style_comparison_image',
  'invalid_case_video_asset',
  'invalid_narration_segment',
  'invalid_narration_timing',
  'scene_has_no_narration',
  'invalid_music_cue',
  'invalid_effect_cue',
  'invalid_audio_experience',
  'invalid_render_version',
  'invalid_render_chunk',
  'invalid_sop_lesson',
  'invalid_diagnostic',
  'invalid_library_source',
  'invalid_video_code',
  'invalid_video_artifact',
  'invalid_workspace_root',
  'invalid_project_settings',
  'invalid_copilot_item',
  'invalid_draft_kind',
  'invalid_draft_item',
  'invalid_draft_file',
  'invalid_draft_value',
  'draft_too_large',
  'invalid_inspiration',
  'invalid_case_cards',
  'invalid_case_card_image',
  'invalid_interview',
  'invalid_interview_draft',
  'invalid_base_hash',
  'invalid_search_query',
]);

const CONFLICT_CODES = new Set([
  'invalid_transition',
  'sample_group_incomplete',
  'sample_group_stale',
  'sample_group_not_approved',
  'material_ambiguous',
  'id_sequence_exhausted',
  'workspace_items_missing',
  'body_already_local',
  'composition_conflict',
  'case_request_conflict',
  'case_revision_conflict',
  'review_conflict',
  'render_not_ready',
  'render_incomplete',
  'render_stale',
  'sop_section_not_proposed',
  'review_pending_exists',
  'draft_conflict',
  'interview_not_enabled',
  'interview_video_not_allowed',
  'interview_draft_conflict',
  'interview_revision_conflict',
]);

export function resolveErrorResponse(error) {
  const rawCode = error instanceof Error ? error.message : 'unknown_error';
  if (rawCode === 'search_index_unavailable') return { status: 503, code: rawCode };
  if (rawCode === 'interview_state_invalid') return { status: 500, code: rawCode };
  if (NOT_FOUND_CODES.has(rawCode)) return { status: 404, code: rawCode };
  if (CONFLICT_CODES.has(rawCode)) return { status: 409, code: rawCode };
  if (BAD_REQUEST_CODES.has(rawCode)) return { status: 400, code: rawCode };
  if (rawCode === 'item_ambiguous') return { status: 500, code: rawCode };
  return { status: 500, code: 'internal_error' };
}
