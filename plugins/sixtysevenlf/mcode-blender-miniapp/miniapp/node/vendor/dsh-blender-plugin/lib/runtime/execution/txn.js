// 事务 API 调用
// @imports
import { extractLoop } from '../core/output/index.js';
export function createTxnApi(E) {
    const { addon } = E;
    /** 事务：snapshot / restore / list / prune / mark / revert / marks / drop / help */
    async function txnCall(op, payload) {
        const body = 'print("LOOP " + K.api("workflow.txn")["dispatch"](' +
            JSON.stringify(String(op || 'list')) +
            ', _json.dumps(_json.loads(' +
            JSON.stringify(JSON.stringify(payload || {})) +
            '))))';
        return extractLoop(await addon.send('execute_code', { code: E.kernelBootstrap + '\nimport json as _json\n' + body }, 300000));
    }
    return { txnCall };
}
//# sourceMappingURL=txn.js.map