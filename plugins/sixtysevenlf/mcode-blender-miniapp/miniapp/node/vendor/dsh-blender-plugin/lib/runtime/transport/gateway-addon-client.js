export class GatewayAddonClient {
    gateway;
    protocolInfo = {
        proto: { id: 'ws', label: 'Gateway WebSocket (protocol 13)', panelHint: '' },
        from: 'gateway',
    };
    constructor(gateway) {
        this.gateway = gateway;
    }
    async ensure() {
        await this.gateway.ensure();
    }
    async protocol() {
        return this.protocolInfo;
    }
    send(type, params = {}, timeoutMs = 120000, opts = {}) {
        return this.gateway.send(type, params, timeoutMs, { instanceId: opts.instanceId });
    }
    /** Fire-and-forget frame (no requestId and no timeout). */
    notify(type, params = {}, opts = {}) {
        return this.gateway.notify(type, params, { instanceId: opts.instanceId });
    }
    close() {
        this.gateway.close();
    }
    supports(instanceId, capability) {
        const instance = this.gateway.list().find((item) => item.instanceId === instanceId);
        return Boolean(instance && instance.capabilities.includes(capability));
    }
    get instances() {
        return this.gateway.list();
    }
    get lastHandshakeError() {
        return this.gateway.lastHandshakeError;
    }
}
//# sourceMappingURL=gateway-addon-client.js.map