/**
 * 替代 schemastery / @deepseek-ai/schemastery 的形态占位。
 *
 * 上游 plugin.js 在模块载入期构造 Config schema，contracts/tool.js 只做
 * “是否存在 .object() 方法”的形态判定。本适配层不做 schema 校验，
 * 因此返回可无限链式调用的占位对象，让上游正常进入完整注册路径。
 */
const chain = new Proxy(function () {}, {
  get(_target, prop) {
    if (prop === 'then') return undefined
    if (prop === Symbol.toPrimitive) return () => ''
    return () => chain
  },
  apply() {
    return chain
  },
})

const make = () => chain

export const object = make
export const string = make
export const number = make
export const integer = make
export const boolean = make
export const any = make
export const natural = make
export const array = make
export const union = make
export const literal = make
export const optional = make

const z = { object, string, number, integer, boolean, any, natural, array, union, literal, optional }
export default z
