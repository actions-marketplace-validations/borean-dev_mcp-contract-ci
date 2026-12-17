import { expect, test } from 'bun:test';
import { snapshot } from '../src/engine';

test('equivalent discovery orders and schema sets yield one lock; ordered data remains significant', () => {
  const a = {
    name: 'a',
    inputSchema: {
      type: 'object',
      required: ['b', 'a'],
      properties: { a: { enum: [2, 1] }, b: { default: [1, 2] } },
    },
  };
  const b = { name: 'b', inputSchema: {} };
  const lock = snapshot({ tools: [b, a] });
  expect(lock.digest).toMatch(/^sha256:[a-f0-9]{64}$/);
  expect(lock.tools.map((t) => t.name)).toEqual(['a', 'b']);
  a.inputSchema.required.reverse();
  a.inputSchema.properties.a.enum.reverse();
  expect(snapshot({ tools: [a, b] })).toEqual(lock);
  expect(snapshot(JSON.parse(JSON.stringify(lock)))).toEqual(lock);
  a.inputSchema.properties.b.default.reverse();
  expect(snapshot({ tools: [b, a] }).digest).not.toBe(lock.digest);
});

test('invalid files and duplicate identities cannot silently become a new baseline', () => {
  for (const value of [
    {},
    { tools: [{}] },
    { tools: [{ name: 'x', inputSchema: { required: 1 } }] },
    { prompts: [{ name: 'x' }, { name: 'x' }] },
    { resources: [{ name: 'x' }] },
  ]) {
    expect(() => snapshot(value)).toThrow();
  }
});
