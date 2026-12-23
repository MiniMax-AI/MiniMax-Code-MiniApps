const RTT_N = 20;
export function createHttpState(startedAt = Date.now()) {
    const stats = {
        frames: 0,
        acts: 0,
        cmds: 0,
        loops: 0,
        views: 0,
        headless: 0,
        plan: 0,
        worker: 0,
        txn: 0,
        preset: 0,
        job: 0,
        selections: 0,
        lastSelectionMs: null,
        lastPlanMs: null,
        lastViewMs: null,
        lastHeadlessMs: null,
        lastFrameMs: null,
        lastActMs: null,
        lastError: null,
        startedAt,
    };
    const reqCounts = new Map();
    const rtt = {
        frame: [],
        act: [],
        view: [],
        headless: [],
        plan: [],
        worker: [],
        job: [],
    };
    const bump = (p) => {
        reqCounts.set(p, (reqCounts.get(p) || 0) + 1);
    };
    const pushRtt = (kind, ms) => {
        const a = rtt[kind];
        if (!a)
            return;
        a.push(Number(ms) || 0);
        if (a.length > RTT_N)
            a.shift();
    };
    const rttView = () => {
        const out = {};
        for (const k of Object.keys(rtt)) {
            const a = [...rtt[k]].sort((x, y) => x - y);
            const q = (p) => a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))] : null;
            out[k] = {
                last: a.length ? a[a.length - 1] : null,
                p50: q(0.5),
                p95: q(0.95),
                n: a.length,
            };
        }
        return out;
    };
    return { stats, reqCounts, rtt, bump, pushRtt, rttView };
}
//# sourceMappingURL=state.js.map