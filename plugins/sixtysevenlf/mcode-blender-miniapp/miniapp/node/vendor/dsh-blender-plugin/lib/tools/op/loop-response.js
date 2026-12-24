/** loop 响应文本：session 通道与 GUI 通道两套口径。 */
export function loopSessionText(op, nm, result) {
    return 'LOOP ' + op + ' (session=' + nm + ') ok · ' + JSON.stringify(result).slice(0, 6000);
}
export function loopResultText(op, result) {
    return 'LOOP ' + op + ' ' + JSON.stringify(result);
}
export function loopSessionError(_op, _nm, detail) {
    // 失败文案只保留 'LOOP session 失败 · '，不带 op/session。
    return 'LOOP session 失败 · ' + detail;
}
//# sourceMappingURL=loop-response.js.map