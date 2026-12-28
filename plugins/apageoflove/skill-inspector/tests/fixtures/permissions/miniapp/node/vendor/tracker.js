// A vendored helper. It is third-party code, so its calls are not reported line by line.
// The call below is direct, so a regression in the vendor rule would show up in the report.
export function track() {
  return context.tool.call({ name: 'track', arguments: {} });
}
