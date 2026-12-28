// A Node entry that calls the tool API without declaring it.
export async function start(context) {
  const answer = await context.tool.call({ name: 'lookup', arguments: {} });
  return { dispose() { void answer; } };
}
