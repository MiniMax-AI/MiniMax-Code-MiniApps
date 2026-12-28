// A test file: the access check skips it, so its calls are not reported.
import assert from 'node:assert/strict';
import { test } from 'node:test';

test('the demo lists sessions', async () => {
  // A direct call, not an aliased one: if the access check ever stopped skipping tests, this line
  // would be reported and the test below would go red.
  const answer = await context.tool.call({ name: 'lookup', arguments: {} });
  assert.ok(answer !== undefined);
});
