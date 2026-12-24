const UI_TIMEOUT_MS = 1500;
export async function uiGetJson(client, path, signal, timeoutMs = UI_TIMEOUT_MS) {
    try {
        const result = await client.requestJson({ method: 'GET', path, timeoutMs }, signal);
        return result.ok ? result.value : null;
    }
    catch {
        return null;
    }
}
export async function uiPostJson(client, path, body) {
    try {
        const result = await client.requestJson({
            method: 'POST',
            path,
            body,
            timeoutMs: UI_TIMEOUT_MS,
        });
        return result.ok ? result.value : null;
    }
    catch {
        return null;
    }
}
//# sourceMappingURL=gateway.js.map