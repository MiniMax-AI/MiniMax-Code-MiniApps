/**
 * 替代 @deepseek-ai/dsh-tools 的最小实现。
 * 上游 vTool() 只用 defineTool() 做运行期校验并原样返回工具定义。
 */
export function defineTool(options) {
  if (!options || typeof options !== 'object') {
    throw new TypeError('defineTool: options must be an object')
  }
  if (typeof options.name !== 'string' || options.name.length === 0) {
    throw new TypeError('defineTool: options.name must be a non-empty string')
  }
  if (typeof options.execute !== 'function') {
    throw new TypeError('defineTool: options.execute must be a function')
  }
  return options
}

export default { defineTool }
