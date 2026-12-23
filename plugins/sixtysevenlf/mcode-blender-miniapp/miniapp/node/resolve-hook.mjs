/**
 * Node resolve hook：把上游宿主专用包名映射到本地 shim。
 * 只映射三个名字，其余解析原样交给 Node。
 */
const SHIMS = new Map([
  ['@deepseek-ai/dsh-tools', new URL('./shims/dsh-tools.mjs', import.meta.url).href],
  ['@deepseek-ai/schemastery', new URL('./shims/schemastery.mjs', import.meta.url).href],
  ['schemastery', new URL('./shims/schemastery.mjs', import.meta.url).href],
])

export async function resolve(specifier, context, nextResolve) {
  const url = SHIMS.get(specifier)
  if (url) return { url, format: 'module', shortCircuit: true }
  return nextResolve(specifier, context)
}
