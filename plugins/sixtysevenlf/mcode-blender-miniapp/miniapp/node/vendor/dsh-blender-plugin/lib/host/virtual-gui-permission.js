import { asRecord, isRecord, text } from '../contracts/dynamic.js';
import { handleVirtualGuiPanel, resetVirtualGuiInstall } from './virtual-gui-panel.js';
import { handleDnnRpc } from '../features/dnn/config.js';
import { handleWebGatewayRpc } from './web-gateway-rpc.js';
let allowed = false;
let source = 'config';
let updatedAt = null;
/** 插件配置/重载时重置默认值；运行时开关不持久化，重启回到配置默认。 */
export function configureVirtualGuiPermission(defaultAllowed) {
    allowed = defaultAllowed === true;
    source = 'config';
    updatedAt = null;
    resetVirtualGuiInstall();
}
export function virtualGuiAllowed() {
    return allowed;
}
export function virtualGuiPermissionView() {
    return { allowed, source, updatedAt };
}
export function setVirtualGuiAllowed(next) {
    allowed = next === true;
    source = 'runtime';
    updatedAt = Date.now();
    return virtualGuiPermissionView();
}
function failure(code, message, details = {}) {
    return {
        ok: false,
        error: { code, message, details: isRecord(details) ? { ...details } : {} },
    };
}
function ownerPeer(peer) {
    const principal = isRecord(peer) ? peer.principal : undefined;
    return isRecord(principal) && principal.kind === 'owner';
}
/** RPC handler（导出用于单测；生产经 registerVirtualGuiPermissionRpc 挂载）。 */
export async function handleVirtualGuiPermission(endpoint, payload, _signal, peer) {
    if (endpoint !== 'permission')
        return failure('not_found', 'unknown endpoint: ' + endpoint);
    if (!ownerPeer(peer))
        return failure('forbidden', 'virtual-gui permission is controlled by the human owner');
    const body = asRecord(payload);
    const op = text(body.op) || 'status';
    if (op === 'status')
        return { ok: true, value: virtualGuiPermissionView() };
    if (op !== 'set')
        return failure('invalid_params', 'op must be status or set');
    if (typeof body.allow !== 'boolean')
        return failure('invalid_params', 'allow must be a boolean');
    return { ok: true, value: setVirtualGuiAllowed(body.allow) };
}
function connectionOf(ctx) {
    const candidate = ctx;
    const service = candidate.connection ??
        (typeof candidate.get === 'function' ? candidate.get('connection') : undefined);
    if (!isRecord(service))
        return null;
    const rpc = service.rpc;
    if (!isRecord(rpc) || typeof rpc.handle !== 'function')
        return null;
    return service;
}
/** Exported for unit tests; the returned handler is the owner-only RPC surface. */
export function dispatchVirtualGuiRpc(binding) {
    return async (endpoint, payload, signal, peer) => {
        if (endpoint === 'virtual-gui')
            return handleVirtualGuiPanel(payload, peer, binding, virtualGuiPermissionView());
        // DNN 配置端点（apply/status/cancel-pending/rollback/download/probe）：
        // 与 virtual-gui 复用同一个 owner-only 通道，不新增 HTTP 路由。
        if (endpoint === 'dnn')
            return handleDnnRpc(payload, peer, binding);
        // Web 只读/选区代理：固定白名单，经当前 binding 访问 Gateway。
        if (endpoint === 'web')
            return handleWebGatewayRpc(payload, peer, binding);
        return handleVirtualGuiPermission(endpoint, payload, signal, peer);
    };
}
/** 把权限/安装端点挂到 DSH 的认证 RPC 通道；没有 connection 服务时静默跳过。 */
export function registerVirtualGuiPermissionRpc(ctx, binding) {
    if (typeof ctx.inject !== 'function')
        return;
    ctx.inject(['connection'], (scope) => {
        const connection = connectionOf(scope);
        if (!connection)
            return;
        try {
            connection.rpc.handle('/dsh-blender', dispatchVirtualGuiRpc(binding));
        }
        catch (error) {
            ctx.logger?.warn?.('[dsh-blender] virtual-gui permission RPC unavailable: ' +
                text(error instanceof Error ? error.message : error));
        }
    });
}
//# sourceMappingURL=virtual-gui-permission.js.map