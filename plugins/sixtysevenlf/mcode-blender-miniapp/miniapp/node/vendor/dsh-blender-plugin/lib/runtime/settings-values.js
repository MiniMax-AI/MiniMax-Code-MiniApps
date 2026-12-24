/** Render engines the host accepts; `''` means "keep the scene engine". */
export const ENGINE_DEFAULT_CHOICES = ['', 'eevee', 'cycles', 'workbench'];
const SHADING_CHOICES = ['WIREFRAME', 'SOLID', 'MATERIAL', 'RENDERED'];
function record(value) {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value
        : {};
}
function bool(value, fallback) {
    return typeof value === 'boolean' ? value : fallback;
}
export function engineDefaultFrom(config) {
    const raw = record(config.engine).default ?? config.engineDefault;
    const text = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    const alias = text === 'blender_eevee' || text === 'blender_eevee_next' ? 'eevee' : text;
    return ENGINE_DEFAULT_CHOICES.includes(alias)
        ? alias
        : '';
}
/** Pause-safe capture defaults; the add-on and the dispatcher must agree on them. */
export function captureDefaultsFrom(config) {
    const raw = record(config.capture);
    const shadingText = typeof raw.shading === 'string' ? raw.shading.trim().toUpperCase() : '';
    const shading = SHADING_CHOICES.includes(shadingText) ? shadingText : null;
    const overlays = typeof raw.overlays === 'boolean' ? raw.overlays : null;
    return {
        overlays,
        background: bool(raw.background, true),
        color_management: bool(raw.colorManagement ?? raw.color_management, true),
        shading,
    };
}
export function diagnosticsDefaultsFrom(config) {
    const raw = record(config.diagnostics);
    const probe = raw.readbackProbe ?? raw.readback_probe;
    return {
        readback_probe: probe === 'always' ? 'always' : 'once',
        timings: bool(raw.timings, false),
    };
}
/**
 * Capabilities the host knows. The add-on intersects this list with its own and
 * reports the names it cannot serve; an unknown name is a degradation, never a
 * failed handshake（决策 9 的第 2 条）。
 */
export const HOST_FEATURES = [
    'settings.runtime',
    'settings.engine',
    'settings.capture',
    'settings.diagnostics',
    'reload',
];
export function featuresListFrom(config) {
    const raw = config.features;
    const extra = Array.isArray(raw)
        ? raw.filter((item) => typeof item === 'string')
        : typeof raw === 'object' &&
            raw &&
            Array.isArray(raw.supported)
            ? raw.supported.filter((item) => typeof item === 'string')
            : [];
    return [...new Set([...HOST_FEATURES, ...extra])].sort();
}
export function engineDefault(config) {
    return engineDefaultFrom(config.fileConfig);
}
export function captureDefaults(config) {
    return captureDefaultsFrom(config.fileConfig);
}
export function diagnosticsDefaults(config) {
    return diagnosticsDefaultsFrom(config.fileConfig);
}
export function featuresList(config) {
    return featuresListFrom(config.fileConfig);
}
//# sourceMappingURL=settings-values.js.map