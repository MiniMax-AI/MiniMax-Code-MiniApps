export const MODEL_STAGES = Object.freeze(['judge', 'explore', 'revalidate', 'compose', 'label']);

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonblank = (value) => typeof value === 'string' && value.trim().length > 0;

export function isExplicitModel(value) {
  return isRecord(value) && nonblank(value.providerId) && nonblank(value.modelId) &&
    (!Object.hasOwn(value, 'variant') || nonblank(value.variant)) &&
    (!Object.hasOwn(value, 'thinking') || (isRecord(value.thinking) && nonblank(value.thinking.effort)));
}

export function normalizeModel(m) {
  if (!m || typeof m !== 'object' || typeof m.providerId !== 'string' || typeof m.modelId !== 'string') return null;
  return {
    providerId: m.providerId, modelId: m.modelId,
    ...(typeof m.variant === 'string' ? { variant: m.variant } : {}),
    ...(m.thinking && typeof m.thinking.effort === 'string' ? { thinking: { effort: m.thinking.effort } } : {}),
  };
}

export function stageModel(s, stage) {
  const order = stage === 'label' ? ['label', 'revalidate', 'judge'] : [stage];
  for (const key of order) {
    const model = normalizeModel(s.models?.[key]);
    if (model) return model;
  }
  return normalizeModel(s.model) || null;
}
