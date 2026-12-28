// A TypeScript file: never executed by the Host, so the access check skips it.
// The call below is direct, so a regression in the `.ts` rule would show up in the report.
export function runTool(): Promise<unknown> {
  return context.tool.call({ name: 'lookup', arguments: {} });
}

export declare function listSessions(): Promise<unknown[]>;
