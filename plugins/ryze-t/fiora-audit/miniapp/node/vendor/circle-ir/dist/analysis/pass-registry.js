import { GENERATED_PASS_REGISTRY } from './pass-registry.generated.js';
/** Every pass in docs/PASSES.md, in document order. */
export const PASS_REGISTRY = GENERATED_PASS_REGISTRY;
/** Passes whose status is `shipped`. */
export function shippedPasses(category) {
    return PASS_REGISTRY.filter((p) => p.status === 'shipped' && (category === undefined || p.category === category));
}
/** Look up one pass by rule_id. */
export function getPassInfo(ruleId) {
    return PASS_REGISTRY.find((p) => p.rule_id === ruleId);
}
//# sourceMappingURL=pass-registry.js.map