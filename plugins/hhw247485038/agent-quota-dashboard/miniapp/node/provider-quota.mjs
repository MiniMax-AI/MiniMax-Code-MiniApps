// Account quota for the coding-agent clients installed on this machine.
//
// The registry in ./providers/index.mjs holds one adapter per client; this
// module stays the single entry point the Node service and the MCP server use.

export { PROVIDERS, readProviderQuotas } from './providers/index.mjs';
