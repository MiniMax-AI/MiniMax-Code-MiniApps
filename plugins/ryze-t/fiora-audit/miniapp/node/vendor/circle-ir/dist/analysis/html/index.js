/**
 * HTML Analysis Module
 *
 * Provides web extraction preprocessing for HTML files:
 * - Script block and event handler extraction
 * - Attribute-level security checks
 * - Result merging for multi-script HTML files
 */
export { extractHtmlContent, } from './html-extractor.js';
export { runHtmlAttributeSecurityChecks } from './html-attribute-security-pass.js';
export { collectVueHtmlBindings, buildVueTemplateProbes, mapVueProbeFlows } from './vue-template-xss-pass.js';
export { mergeHtmlResults, } from './html-merge.js';
//# sourceMappingURL=index.js.map