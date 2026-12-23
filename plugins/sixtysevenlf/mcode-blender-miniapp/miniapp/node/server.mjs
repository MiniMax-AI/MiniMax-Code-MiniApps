/**
 * mcode-blender-miniapp —— dsh-blender-plugin v3.1.0-alpha.2（main · R54）的 Mini App 适配层。
 *
 * 一个 Node 服务同时承担三件事：
 *   1. 以最小假 ctx 加载上游 host 插件（lib/plugin.js 的 apply），由上游自己看护 Gateway 子进程；
 *   2. 在 context.listen 端口上提供页面与页面 API（/、/api/info、/api/call）；
 *   3. 在同一端口上提供受管 MCP（Streamable HTTP，/mcp/blender），把上游 6 个模型工具交给 Agent。
 *
 * 不重写上游工具：工具入参表（parameters）转成 JSON Schema，回执复用工具自带的 output.render。
 */
import { register } from 'node:module'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const VENDOR = path.join(HERE, 'vendor', 'dsh-blender-plugin')
const CLIENT_DIR = path.join(HERE, '..', 'client')

const SERVER_NAME = 'mcode-blender-miniapp'
const SERVER_VERSION = '0.2.0'
const UPSTREAM_VERSION = '3.1.0-alpha.2'
const DEFAULT_GATEWAY_PORT = 29877
const MCP_PATH = '/mcp/blender'
const SURFACE_PATHS = new Set(['/', '/dashboard', '/index.html'])
const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05']

// stdout 留给诊断日志；上游 console.log 改道 stderr，避免污染任何协议流。
console.log = (...args) => {
  try { console.error('[blender-miniapp]', ...args) } catch { /* ignore */ }
}

let hookRegistered = false
function ensureHook() {
  if (hookRegistered) return
  hookRegistered = true
  register('./resolve-hook.mjs', import.meta.url)
}

function logEvent(logger, code, fields) {
  try { logger?.info?.(code, fields) } catch { /* ignore */ }
  try { console.error('[blender-miniapp] ' + code + (fields ? ' ' + JSON.stringify(fields) : '')) } catch { /* ignore */ }
}

/* ── 假宿主 ctx ─────────────────────────────────────────────────── */

function pngSize(buf) {
  if (!buf || buf.length < 24) return { width: 0, height: 0 }
  if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) {
    return { width: 0, height: 0 }
  }
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

function makeAttachments() {
  const store = new Map()
  let seq = 0
  const service = {
    imageLimits: { mediaTypes: ['image/png', 'image/jpeg', 'image/webp'] },
    async saveImage(input) {
      const data = Buffer.isBuffer(input.data) ? input.data : Buffer.from(input.data)
      const mediaType = String(input.mediaType || 'image/png')
      const name = String(input.name || 'frame.png')
      const id = 'blender-' + String(process.pid) + '-' + String(++seq)
      const { width, height } = pngSize(data)
      store.set(id, { data, mediaType, name, width, height })
      while (store.size > 24) store.delete(store.keys().next().value)
      return { attachmentId: id, mediaType, bytes: data.length, width, height, name }
    },
  }
  return { service, store }
}

function makeCtx() {
  const list = []
  const disposers = []
  const att = makeAttachments()
  const ctx = {
    effect(fn, key) {
      const disposer = fn()
      if (typeof disposer === 'function') disposers.push({ key: String(key || ''), disposer })
      return disposer
    },
    inject() {
      // skills 由插件清单 skills/ 提供；connection RPC 在 Mini App 里不存在。
    },
    tools: {
      register(tool) {
        list.push(tool)
        return () => {
          const i = list.indexOf(tool)
          if (i >= 0) list.splice(i, 1)
        }
      },
      guard() {
        return () => {}
      },
    },
    get(name) {
      return name === 'attachments' ? att.service : undefined
    },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    profileContext: null,
    __tools: list,
    __disposers: disposers,
    __attachments: att,
  }
  return ctx
}

/* ── 配置 ───────────────────────────────────────────────────────── */

function seedConfig(dataDir) {
  const packaged = path.join(VENDOR, 'dsh-blender.config.json')
  const target = path.join(dataDir, 'dsh-blender.config.json')
  if (!existsSync(target)) {
    let raw = '{}'
    if (existsSync(packaged)) raw = readFileSync(packaged, 'utf8')
    writeFileSync(target, raw, 'utf8')
  }
  let parsed = {}
  try { parsed = JSON.parse(readFileSync(target, 'utf8')) } catch { parsed = {} }
  return { target, parsed }
}

/* ── MCP 映射 ───────────────────────────────────────────────────── */

const TYPE_MAP = {
  string: 'string',
  text: 'string',
  integer: 'integer',
  number: 'number',
  boolean: 'boolean',
  json: 'object',
  object: 'object',
  array: 'array',
}

function toInputSchema(parameters) {
  const properties = {}
  const required = []
  for (const [key, spec] of Object.entries(parameters || {})) {
    if (!spec || typeof spec !== 'object') continue
    const type = TYPE_MAP[spec.type] || 'string'
    const prop = { type }
    let description = typeof spec.description === 'string' ? spec.description : ''
    if (type === 'object' && (spec.type === 'json' || spec.additionalProperties === true)) {
      prop.additionalProperties = true
      description = description
        ? description + '（JSON 对象；上游同时接受 JSON 字符串）'
        : 'JSON 对象（上游同时接受 JSON 字符串）'
    }
    if (description) prop.description = description
    if (Array.isArray(spec.enum)) prop.enum = spec.enum
    if (spec.items && typeof spec.items === 'object') prop.items = spec.items
    if (spec.default !== undefined) prop.default = spec.default
    properties[key] = prop
    if (spec.required === true) required.push(key)
  }
  const schema = { type: 'object', properties }
  if (required.length > 0) schema.required = required
  return schema
}

function safeJson(value) {
  try {
    const s = JSON.stringify(value, null, 2)
    return s === undefined ? String(value) : s
  } catch {
    return String(value)
  }
}

function isFailure(value) {
  return !!(value && typeof value === 'object' && value.envelope && typeof value.envelope === 'object' && value.envelope.ok === false)
}

function toContent(tool, args, value, attachmentStore) {
  let blocks = null
  const render = tool && tool.output && tool.output.render
  if (typeof render === 'function') {
    try {
      blocks = render(args, value)
    } catch (e) {
      console.error('[blender-miniapp] output.render 失败：' + (e && e.message ? e.message : String(e)))
    }
  }
  if (!Array.isArray(blocks)) {
    blocks = [{ type: 'text', text: typeof value === 'string' ? value : safeJson(value) }]
  }
  const content = []
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text') {
      content.push({ type: 'text', text: String(block.text === undefined ? '' : block.text) })
      continue
    }
    if (block.type === 'image') {
      const ref = block.attachment
      const id = ref && typeof ref === 'object' ? ref.attachmentId : ref
      const rec = typeof id === 'string' ? attachmentStore.get(id) : null
      if (rec) content.push({ type: 'image', data: rec.data.toString('base64'), mimeType: rec.mediaType })
      else content.push({ type: 'text', text: '[图片未随回执返回：' + String(id === undefined ? 'unknown' : id) + ']' })
    }
  }
  if (content.length === 0) content.push({ type: 'text', text: safeJson(value) })
  return content
}

/* ── 启动 ───────────────────────────────────────────────────────── */

export async function start(context) {
  const dataDir = context.dataDir
  mkdirSync(dataDir, { recursive: true })
  const home = path.join(dataDir, 'blender-home')
  const work = path.join(dataDir, 'blender-work')
  mkdirSync(home, { recursive: true })
  mkdirSync(work, { recursive: true })

  const cfgInfo = seedConfig(dataDir)
  const gatewayPort = Number(cfgInfo.parsed.gatewayPort || cfgInfo.parsed.httpPort || DEFAULT_GATEWAY_PORT) || DEFAULT_GATEWAY_PORT

  process.env.DSH_BLENDER_CONFIG = cfgInfo.target
  process.env.DSH_BLENDER_HOME = home
  process.env.DSH_BLENDER_WORKDIR = work
  // 共享 root 沿用上游默认（$DSH_HOME/dsh-blender 或 ~/.dsh/dsh-blender）：
  // Gateway 会把本宿主端点登记到 <shared root>/runtime/host-*.json，Blender 的
  // DSH Blender Bridge 面板据此发现并绑定本 Mini App 的 Gateway。
  if (!process.env.DSH_HOST_ID) process.env.DSH_HOST_ID = 'mcode-miniapp-' + String(context.pluginId || 'blender')
  if (!process.env.DSH_BLENDER_GATEWAY_PORT) process.env.DSH_BLENDER_GATEWAY_PORT = String(gatewayPort)

  ensureHook()

  let tools = []
  let ctx = null
  let upstreamVersion = UPSTREAM_VERSION
  let bootError = null
  try {
    const pluginMod = await import(pathToFileURL(path.join(VENDOR, 'lib', 'plugin.js')).href)
    const constsMod = await import(pathToFileURL(path.join(VENDOR, 'lib', 'constants.js')).href)
    upstreamVersion = String(constsMod.PLUGIN_VERSION || UPSTREAM_VERSION)
    ctx = makeCtx()
    pluginMod.apply(ctx, { port: gatewayPort, autoStart: true, tui: false, allowVirtualGui: false })
    tools = ctx.__tools
    logEvent(context.logger, 'blender.ready', { upstream: upstreamVersion, tools: tools.length, gatewayPort })
  } catch (e) {
    bootError = e && e.stack ? e.stack : String(e)
    logEvent(context.logger, 'blender.boot_failed', { error: String(e && e.message || e) })
    try { console.error(bootError) } catch { /* ignore */ }
  }

  const attachmentStore = ctx ? ctx.__attachments.store : new Map()

  async function invokeTool(name, args) {
    if (!tools.length) {
      return { isError: true, content: [{ type: 'text', text: '上游 Blender 运行时未加载：' + String(bootError || 'unknown') }] }
    }
    const tool = tools.find((t) => t.name === name)
    if (!tool) {
      return { isError: true, content: [{ type: 'text', text: '未知工具：' + String(name) + '（可用：' + tools.map((t) => t.name).join(', ') + '）' }] }
    }
    const ac = new AbortController()
    const timeoutMs = Number(tool.timeoutMs) > 0 ? Number(tool.timeoutMs) : 600000
    const timer = setTimeout(() => ac.abort(new Error('工具超时 ' + String(timeoutMs) + 'ms')), timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
    try {
      const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      const value = await tool.execute(input, { signal: ac.signal })
      return { isError: isFailure(value), content: toContent(tool, input, value, attachmentStore) }
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: '工具执行异常：' + (e && e.message ? e.message : String(e)) }] }
    } finally {
      clearTimeout(timer)
    }
  }

  function listTools() {
    return tools.map((t) => ({
      name: t.name,
      description: String(t.description || ''),
      inputSchema: toInputSchema(t.parameters),
    }))
  }

  async function rpc(method, params) {
    switch (method) {
      case 'initialize': {
        const want = params && typeof params.protocolVersion === 'string' ? params.protocolVersion : ''
        return {
          protocolVersion: SUPPORTED_PROTOCOLS.includes(want) ? want : '2025-03-26',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
          instructions:
            'dsh-blender-plugin v' + upstreamVersion + '（Mini App 适配）：' +
            String(tools.length) + ' 个 Blender 工具。不确定用哪个 op 时先查 blender_op(action="help") 或 blender_session(action="help")。',
        }
      }
      case 'ping':
        return {}
      case 'tools/list':
        return { tools: listTools() }
      case 'tools/call': {
        const name = params && typeof params.name === 'string' ? params.name : ''
        const args = params && params.arguments && typeof params.arguments === 'object' ? params.arguments : {}
        const result = await invokeTool(name, args)
        return { content: result.content, isError: result.isError }
      }
      default:
        throw Object.assign(new Error('method not found: ' + method), { code: -32601 })
    }
  }

  function sendJson(res, status, payload) {
    const body = JSON.stringify(payload)
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(body)
  }

  function readBody(req, limit = 8 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
      const chunks = []
      let size = 0
      req.on('data', (chunk) => {
        size += chunk.length
        if (size > limit) {
          reject(Object.assign(new Error('payload too large'), { code: 413 }))
          req.destroy()
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      req.on('error', reject)
    })
  }

  async function readJson(req) {
    const raw = await readBody(req)
    if (!raw.trim()) return null
    return JSON.parse(raw)
  }

  const staticFiles = new Map([
    ['/app.js', { file: 'app.js', type: 'text/javascript; charset=utf-8' }],
    ['/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }],
  ])

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://miniapp.local')
    const pathname = url.pathname
    try {
      if (req.method === 'GET' && SURFACE_PATHS.has(pathname)) {
        const html = readFileSync(path.join(CLIENT_DIR, 'index.html'))
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        res.end(html)
        return
      }
      if (req.method === 'GET' && staticFiles.has(pathname)) {
        const entry = staticFiles.get(pathname)
        const data = readFileSync(path.join(CLIENT_DIR, entry.file))
        res.writeHead(200, { 'content-type': entry.type, 'cache-control': 'no-store' })
        res.end(data)
        return
      }
      if (req.method === 'GET' && pathname === '/api/info') {
        sendJson(res, 200, {
          ok: !bootError,
          pluginId: context.pluginId,
          serverVersion: SERVER_VERSION,
          upstreamVersion,
          gatewayPort,
          configFile: cfgInfo.target,
          blenderExe: cfgInfo.parsed.blenderExe || null,
          bootError,
          tools: tools.map((t) => ({ name: t.name, description: String(t.description || '').split('\n')[0].slice(0, 200) })),
        })
        return
      }
      if (req.method === 'POST' && pathname === '/api/call') {
        const body = await readJson(req)
        const name = body && typeof body.name === 'string' ? body.name : ''
        const args = body && body.args && typeof body.args === 'object' ? body.args : {}
        const result = await invokeTool(name, args)
        sendJson(res, 200, { ok: true, isError: result.isError, content: result.content })
        return
      }
      if (pathname === MCP_PATH) {
        if (req.method === 'GET') {
          res.writeHead(405, { 'content-type': 'application/json; charset=utf-8', allow: 'POST' })
          res.end(JSON.stringify({ error: 'method_not_allowed' }))
          return
        }
        if (req.method !== 'POST') {
          res.writeHead(405, { allow: 'POST' })
          res.end()
          return
        }
        const body = await readJson(req)
        const messages = Array.isArray(body) ? body : [body]
        const responses = []
        for (const msg of messages) {
          if (!msg || typeof msg !== 'object' || typeof msg.method !== 'string') continue
          if (msg.method.startsWith('notifications/')) continue
          const id = msg.id
          try {
            const result = await rpc(msg.method, msg.params)
            if (id !== undefined && id !== null) responses.push({ jsonrpc: '2.0', id, result })
          } catch (e) {
            if (id !== undefined && id !== null) {
              responses.push({ jsonrpc: '2.0', id, error: { code: Number(e && e.code) || -32603, message: String(e && e.message || e) } })
            }
          }
        }
        if (responses.length === 0) {
          res.writeHead(202, { 'cache-control': 'no-store' })
          res.end()
          return
        }
        sendJson(res, 200, Array.isArray(body) ? responses : responses[0])
        return
      }
      sendJson(res, 404, { error: 'not_found', path: pathname })
    } catch (e) {
      const code = e && e.code === 413 ? 413 : 500
      if (!res.headersSent) sendJson(res, code, { error: 'request_failed', message: String(e && e.message || e) })
      else res.end()
    }
  })

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error)
    server.once('error', onError)
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError)
      resolve()
    })
  })

  let disposal
  const dispose = () => {
    if (disposal) return disposal
    context.signal.removeEventListener('abort', onAbort)
    disposal = (async () => {
      try {
        if (ctx) {
          for (const item of [...ctx.__disposers].reverse()) {
            try {
              const r = item.disposer()
              if (r && typeof r.then === 'function') await Promise.race([r.catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 1200))])
            } catch { /* ignore */ }
          }
        }
      } finally {
        await new Promise((resolve) => {
          try { server.close(() => resolve()) } catch { resolve() }
          setTimeout(resolve, 1200)
        })
      }
    })()
    return disposal
  }
  const onAbort = () => {
    void dispose().catch(() => undefined)
  }
  context.signal.addEventListener('abort', onAbort, { once: true })
  if (context.signal.aborted) await dispose()

  return { dispose }
}
