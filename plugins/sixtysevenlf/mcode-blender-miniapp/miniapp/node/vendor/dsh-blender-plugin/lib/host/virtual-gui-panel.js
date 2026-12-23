/**
 * virtual-gui 的宿主安装/状态 RPC。
 *
 * 浏览器侧 DSH Plugins 页面只负责展示与收集人类动作：开关、缺失依赖、安装进度。
 * 安装命令只来自 Gateway /doctor 的 virtualGui.installPlans，宿主只执行计划里
 * 已经展示给用户的 oneClick argv；手动步骤原样返回，不在这里拼包管理器命令。
 *
 * 这是宿主进程能力，不是模型工具：只有 DSH 认证的 owner peer 可以调用。
 */
import { asArray, asRecord, isRecord, text } from '../contracts/dynamic.js';
import { gatewayJson } from '../gateway-client/index.js';
import { runHostInstall } from '../tui/install.js';
const INSTALL_LINE_LIMIT = 8;
const INSTALL_LINE_CHARS = 200;
function idleInstall() {
    return {
        state: 'idle',
        planId: '',
        label: '',
        startedAt: null,
        finishedAt: null,
        ok: null,
        detail: '',
        lines: [],
    };
}
let install = idleInstall();
/** 插件重载/测试之间清掉上一次安装进度。 */
export function resetVirtualGuiInstall() {
    install = idleInstall();
}
export function virtualGuiInstallView() {
    return { ...install, lines: install.lines.slice() };
}
function appendInstallOutput(chunk) {
    const lines = String(chunk)
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => line.slice(0, INSTALL_LINE_CHARS));
    if (lines.length === 0)
        return;
    install = {
        ...install,
        lines: install.lines.concat(lines).slice(-INSTALL_LINE_LIMIT),
    };
}
/** 启动一次已通过校验的一键安装；返回立即可见的 installing 快照。 */
export function startVirtualGuiInstall(plan, runner = runHostInstall) {
    install = {
        state: 'installing',
        planId: plan.id,
        label: plan.label,
        startedAt: Date.now(),
        finishedAt: null,
        ok: null,
        detail: '',
        lines: [],
    };
    void runner(plan, appendInstallOutput)
        .then((result) => {
        install = {
            ...install,
            state: result.ok ? 'done' : 'failed',
            finishedAt: Date.now(),
            ok: result.ok,
            detail: String(result.detail || '').slice(0, 500),
        };
    })
        .catch((error) => {
        install = {
            ...install,
            state: 'failed',
            finishedAt: Date.now(),
            ok: false,
            detail: String(error instanceof Error ? error.message : error).slice(0, 500),
        };
    });
    return virtualGuiInstallView();
}
function planFrom(value) {
    const row = asRecord(value);
    const id = text(row.id);
    if (!id)
        return null;
    const oneClick = asArray(row.oneClick)
        .map((item) => text(item))
        .filter((item) => item.length > 0);
    const steps = asArray(row.steps)
        .map((item) => {
        const step = asRecord(item);
        const command = text(step.command);
        if (!command)
            return null;
        return { description: text(step.description) || command, command };
    })
        .filter((step) => step !== null);
    return {
        id,
        label: text(row.label) || id,
        ok: row.ok === true,
        needsRoot: row.needsRoot === true,
        supported: row.supported === true && oneClick.length > 0,
        oneClick: oneClick.length > 0 ? oneClick : null,
        command: text(row.command) || null,
        steps,
        reason: text(row.reason) || undefined,
    };
}
/** 把 /doctor 的动态 installPlans 收窄成宿主可执行的计划；非法行直接丢弃。 */
export function normalizeInstallPlans(value) {
    return asArray(value)
        .map(planFrom)
        .filter((plan) => plan !== null);
}
function failure(code, message, details = {}) {
    return {
        ok: false,
        error: { code, message, details: isRecord(details) ? { ...details } : {} },
    };
}
function ownerPeer(peer) {
    const principal = asRecord(peer).principal;
    return asRecord(principal).kind === 'owner';
}
async function defaultDoctor(binding) {
    return gatewayJson(binding.client, '/doctor', 60000);
}
async function readCapabilities(binding, deps) {
    const supervisor = binding.supervisor;
    const ensure = deps.ensureReady || (() => binding.ensureReady().then((result) => result.ok));
    const doctor = deps.doctor || defaultDoctor;
    let reachable;
    try {
        reachable = await ensure();
    }
    catch {
        reachable = false;
    }
    if (!reachable) {
        const ownerFailure = supervisor.lastFailure();
        if (ownerFailure) {
            return failure(ownerFailure.code, ownerFailure.root_cause + ' ' + ownerFailure.fix, {
                failure: ownerFailure,
            });
        }
        return failure('backend_unreachable', 'Gateway 不可达；先启动 DSH Blender Gateway');
    }
    let body;
    try {
        body = await doctor(binding);
    }
    catch (error) {
        return failure('doctor_failed', '读取 /doctor 失败：' + text(error instanceof Error ? error.message : error));
    }
    // gatewayJson reports transport errors as a Failure body; keep the alpha.1
    // doctor_failed classification instead of calling it a missing capability.
    if (body.ok === false && body.transport === true) {
        return failure('doctor_failed', '读取 /doctor 失败：' + text(body.root_cause || body.error));
    }
    const capability = asRecord(body.virtualGui);
    if (Object.keys(capability).length === 0) {
        return failure('virtual_gui_unavailable', '/doctor 没有返回 virtualGui 能力块');
    }
    const plans = normalizeInstallPlans(capability.installPlans);
    const copy = { ...capability };
    delete copy.installPlans;
    return { capability: copy, plans };
}
/** RPC handler：op=status | install | install-status。 */
export async function handleVirtualGuiPanel(payload, _peer, binding, permission, deps = {}) {
    const body = asRecord(payload);
    const op = text(body.op) || 'status';
    if (!ownerPeer(_peer))
        return failure('forbidden', 'virtual-gui settings are controlled by the human owner');
    if (op === 'install-status') {
        return { ok: true, value: { install: virtualGuiInstallView() } };
    }
    if (op === 'install') {
        if (install.state === 'installing')
            return failure('install_in_progress', '已有安装正在进行，等它结束再试');
        const planId = text(body.planId);
        if (!planId)
            return failure('invalid_params', 'planId must be a non-empty string');
        const read = await readCapabilities(binding, deps);
        if ('ok' in read)
            return read;
        const plan = read.plans.find((candidate) => candidate.id === planId);
        if (!plan)
            return failure('plan_not_found', '安装计划不存在或已过期；重新检测依赖后再试', {
                planId,
            });
        if (plan.ok)
            return failure('already_installed', plan.label + ' 已经就绪', { planId });
        if (!plan.supported || !plan.oneClick) {
            return failure('manual_install_required', plan.reason || '该依赖没有一键安装命令，请按显示的步骤手动安装', {
                planId,
                command: plan.command,
                steps: plan.steps,
            });
        }
        const started = (deps.startInstall || startVirtualGuiInstall)(plan);
        return { ok: true, value: { started: true, install: started } };
    }
    if (op !== 'status')
        return failure('invalid_params', 'op must be status, install, or install-status');
    const read = await readCapabilities(binding, deps);
    if ('ok' in read)
        return read;
    return {
        ok: true,
        value: {
            permission,
            capability: read.capability,
            plans: read.plans,
            install: virtualGuiInstallView(),
        },
    };
}
//# sourceMappingURL=virtual-gui-panel.js.map