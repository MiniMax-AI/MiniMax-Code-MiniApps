import { asRecord, isRecord, text } from '../../contracts/dynamic.js';
import { gatewayPost } from '../../gateway-client/index.js';
import { isFailureCode } from '#shared/protocol/failure.js';
import { toolError } from '../errors.js';
/** POST /lease { action, ... } — the Gateway route is the session transport. */
export async function sessionAction(binding, action, payload = {}, timeoutMs = 20000) {
    try {
        return await gatewayPost(binding.client, '/lease', { action, ...payload }, timeoutMs);
    }
    catch (e) {
        return {
            ok: false,
            code: 'gateway_unreachable',
            stage: 'transport',
            root_cause: 'Gateway 不可达 · ' + text(e),
            fix: '确认 DSH 插件已启动本地 Gateway（127.0.0.1:' +
                String(binding.endpoint().port) +
                '）；Gateway 由宿主管理，不要启动第二个 Blender 进程。',
            evidence: { action },
        };
    }
}
/** Map one Gateway availability failure body to the tool error channel. */
export function gatewayFailure(body, what) {
    const candidate = String(body.code || body.error || '');
    const code = isFailureCode(candidate) ? candidate : 'backend_error';
    const stage = typeof body.stage === 'string' ? body.stage : undefined;
    const root = String(body.root_cause || body.error || what + ' 失败');
    const fix = String(body.fix || body.hint || '会话或 Gateway 状态变化后重试');
    const evidence = isRecord(body.evidence) ? JSON.stringify(body.evidence) : undefined;
    return toolError(code, { message: what + ' 失败 · ' + root, next_action: fix, detail: evidence }, stage);
}
export function isFailureBody(body) {
    return body.ok === false;
}
/** Visible sessions for this caller. */
export async function listSessions(binding) {
    const r = await sessionAction(binding, 'list');
    if (r.ok !== true)
        return { ok: false, failure: gatewayFailure(r, 'session list') };
    const rows = Array.isArray(r.sessions) ? r.sessions : [];
    return { ok: true, sessions: rows.filter(isRecord).map(asRecord) };
}
/** Ready rows with a connected addon instance, optionally restricted to a kind. */
export function readyRows(sessions, kind) {
    const ready = sessions.filter((s) => String(s.status || '') === 'ready' && !!String(s.instanceId || ''));
    return kind ? ready.filter((s) => String(s.kind || '') === kind) : ready;
}
/** One ready row, optionally the explicitly requested session id. */
export function readyRow(sessions, kind, sessionId) {
    const rows = readyRows(sessions, kind);
    if (sessionId)
        return rows.find((s) => String(s.id || '') === sessionId) ?? null;
    return (rows.find((s) => String(s.kind || '') === 'user-gui') ??
        rows.find((s) => String(s.kind || '') === 'virtual-gui') ??
        rows[0] ??
        null);
}
/**
 * Decision-required failure used when an executing tool has no ready GUI
 * session. It must never spawn Blender; it names the two explicit choices the
 * user can take (attach an open Blender, or ask a human to allow a virtual-gui).
 */
export function sessionRequiredFailure(detail) {
    const choices = [
        {
            action: 'attach',
            tool: 'blender_session',
            summary: '在 Blender 里打开 GUI，然后在 N 面板点 Connect，再 blender_session action=attach',
        },
        {
            action: 'start',
            tool: 'blender_session',
            kind: 'virtual-gui',
            summary: '由用户在 Blender Presence 面板允许后启动 virtual-gui（默认不允许）',
        },
    ];
    return toolError('session_required', {
        message: 'Blender 未附着：没有 ready 的 GUI 会话（不会自动启动 Blender 或转 headless）',
        next_action: '先让用户打开 Blender 并连接（blender_session action=attach），或经用户同意启动 virtual-gui（blender_session action=start kind=virtual-gui）。',
        detail: JSON.stringify({ choices, detail: detail || null }),
    }, 'session');
}
function sessionChoice(row) {
    return text(row.id) + ' · ' + text(row.kind) + ' · instance=' + text(row.instanceId || '-');
}
/**
 * Resolve the ready GUI session for a session-bound tool call.
 *
 * A caller that names a session gets exactly that session. Without a name,
 * multiple ready sessions are an error rather than a silent first-row pick:
 * the Gateway already refuses to guess between addon instances, and the host
 * must not reintroduce that guess one layer up.
 */
export async function requireReadySession(binding, kind, sessionId) {
    const listed = await listSessions(binding);
    if (!listed.ok)
        return listed;
    const rows = readyRows(listed.sessions, kind);
    if (sessionId) {
        const row = rows.find((s) => String(s.id || '') === sessionId);
        if (row)
            return { ok: true, session: row, instanceId: String(row.instanceId || '') };
        const any = listed.sessions.find((s) => String(s.id || '') === sessionId);
        if (!any)
            return {
                ok: false,
                failure: toolError('session_not_found', {
                    message: '会话不存在：' + sessionId,
                    next_action: 'blender_session action=list 查看当前会话 id，再用 session_id 指定；单实例可省略。',
                }),
            };
        return {
            ok: false,
            failure: toolError('session_not_ready', {
                message: '会话未就绪：' + sessionChoice(any),
                next_action: '在 Blender N 面板重新 Connect，或 blender_session action=status 确认实例已连接后重试。',
            }),
        };
    }
    if (!rows.length)
        return { ok: false, failure: sessionRequiredFailure() };
    if (rows.length > 1)
        return {
            ok: false,
            failure: toolError('session_ambiguous', {
                message: '有 ' +
                    String(rows.length) +
                    ' 个 ready 的 GUI 会话，必须用 session_id 明确选择：' +
                    rows.map(sessionChoice).join(' | '),
                next_action: '先 blender_session action=list 查看会话 id，再在调用里传 session_id=<id>；单实例可省略。',
            }),
        };
    const row = rows[0];
    return { ok: true, session: row, instanceId: String(row.instanceId || '') };
}
/** Session id used by mutating routes (txn/py/view) for ownership + scope checks. */
export function sessionIdOf(row) {
    return String(row.id || '');
}
/**
 * Best-effort presence publication after a successful see/frame. Presence is
 * read-only data; a failure here must never turn a good frame into an error.
 */
export async function publishView(binding, sessionId, view) {
    if (!sessionId)
        return;
    try {
        await sessionAction(binding, 'update_view', { sessionId, view }, 5000);
    }
    catch {
        /* presence is observational */
    }
}
/** Best-effort transient notice (full-window capture). Never throws. */
export async function publishNotice(binding, sessionId, text) {
    if (!sessionId)
        return;
    try {
        await sessionAction(binding, 'presence_notice', { sessionId, text }, 5000);
    }
    catch {
        /* notice is observational */
    }
}
//# sourceMappingURL=session.js.map