export function publishPresence(publisher, session, rows) {
    if (!publisher || session.kind !== 'user-gui' || !session.instanceId)
        return;
    publisher({
        instanceId: session.instanceId,
        agents: rows,
        paused: session.paused,
        notice: session.notice,
    });
}
//# sourceMappingURL=presence-publish.js.map