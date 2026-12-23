function presencePayload(push) {
    return {
        instanceId: push.instanceId,
        paused: push.paused,
        agents: push.agents,
        ...(push.notice ? { notice: push.notice } : {}),
    };
}
export function createPresencePublisher(client) {
    return (push) => {
        if (client.supports(push.instanceId, 'presence_update')) {
            try {
                client.notify('presence_update', { presence: presencePayload(push) }, {
                    instanceId: push.instanceId,
                });
            }
            catch {
                /* presence_update is best-effort; never derive state from a screenshot */
            }
            return;
        }
        void client
            .send('get_viewport_screenshot', { presence: JSON.stringify(presencePayload(push)) }, 3000, {
            instanceId: push.instanceId,
        })
            .catch(() => {
            /* presence is best-effort; a disconnected add-on is not an error */
        });
    };
}
//# sourceMappingURL=presence-push.js.map