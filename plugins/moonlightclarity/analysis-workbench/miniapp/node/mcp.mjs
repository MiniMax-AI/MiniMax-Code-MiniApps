import { ANALYSIS_TOOL } from './analysis-tool.mjs';

const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
// Deleting a whole analysis is left to the user, on the page.
const TOOL = { ...ANALYSIS_TOOL, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } };

/** Answer one JSON-RPC message; undefined for notifications. */
export async function handleMessage(handler, message, logger) {
  if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
  }
  const { id, method, params } = message;
  if (id === undefined) return undefined;
  const ok = result => ({ jsonrpc: '2.0', id, result });
  const fail = (code, text) => ({ jsonrpc: '2.0', id, error: { code, message: text } });
  if (method === 'ping') return ok({});
  if (method === 'initialize') {
    return ok({
      protocolVersion: VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : VERSIONS[0],
      capabilities: { tools: {} },
      serverInfo: { name: 'analysis-workbench', version: '1.0.0' },
      instructions: 'Weigh competing hypotheses against evidence, look for what contradicts the favourite, answer every method step, and never invent evidence, quotes or sources. The user edits the same analysis, so open it again before changing something read earlier.',
    });
  }
  if (method === 'tools/list') return ok({ tools: [TOOL] });
  if (method !== 'tools/call') return fail(-32601, `Method not found: ${method}`);
  if (params?.name !== TOOL.name) return fail(-32602, `Unknown tool: ${params?.name}`);
  try {
    // Refusals go back as tool results so the Agent can correct the call.
    const result = await handler(params.arguments);
    return ok({ ...(result.failed ? { isError: true } : {}), content: [{ type: 'text', text: result.failed ? `${result.code}: ${result.text}` : result.text }, ...(result.images ?? []).map(data => ({ type: 'image', data, mimeType: 'image/png' }))] });
  } catch (error) {
    logger.error('analysis.tool.failed', { code: error?.code });
    return ok({ isError: true, content: [{ type: 'text', text: 'The analysis could not be read or saved.' }] });
  }
}
