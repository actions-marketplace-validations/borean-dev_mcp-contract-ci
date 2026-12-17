import { test, expect } from 'bun:test';
import { snapshot, diff, format, type Schema } from '../src/engine';

function tool(field: Schema, output = false) {
  const schema = { type: 'object', properties: { q: field } };
  return snapshot({
    tools: [
      { name: 'lookup', inputSchema: output ? {} : schema, ...(output ? { outputSchema: schema } : {}) },
    ],
  });
}
for (const [from, to, level] of [
  [{ type: 'number' }, { type: 'integer' }, 'breaking'],
  [{ type: 'string' }, { type: 'number' }, 'breaking'],
  [{ type: ['string', 'null'] }, { type: 'string' }, 'breaking'],
  [{ type: 'integer' }, { type: 'number' }, 'safe'],
  [{ enum: [1, 2] }, { enum: [1] }, 'breaking'],
  [{ enum: ['x'] }, { enum: ['y', 'x'] }, 'safe'],
  [{ minimum: 1 }, { minimum: 2 }, 'breaking'],
  [{ maximum: 10 }, { maximum: 5 }, 'breaking'],
  [{ minLength: 2 }, { minLength: 4 }, 'breaking'],
  [{ maxLength: 6 }, { maxLength: 5 }, 'breaking'],
  [{}, { maxLength: 5 }, 'breaking'],
  [{ maxLength: 5 }, {}, 'safe'],
  [{ minimum: 5 }, { minimum: 0 }, 'safe'],
  [{ additionalProperties: true }, { additionalProperties: false }, 'breaking'],
  [{ additionalProperties: false }, {}, 'safe'],
  [{ items: { type: 'number' } }, { items: { type: 'integer' } }, 'breaking'],
  [{ default: false }, { default: true }, 'warning'],
  [{ description: 'x' }, { description: 'very different' }, 'warning'],
  [{}, { deprecated: true }, 'warning'],
  [{}, { required: ['q'], properties: { q: {} } }, 'breaking'],
  [{ properties: { q: {} } }, { required: ['q'], properties: { q: {} } }, 'breaking'],
  [{ properties: { q: {} } }, {}, 'warning'],
  [{}, { properties: { q: {} } }, 'safe'],
] as const) {
  test(`${level} input ${JSON.stringify(from)} -> ${JSON.stringify(to)}`, () => {
    const changes = diff(tool(from as Schema), tool(to as Schema)).changes;
    expect(changes.map((c) => c.severity)).toEqual([level]);
    expect(changes[0].path).toStartWith('/tools/lookup/inputSchema/properties/q');
  });
}
test('output compatibility runs in the opposite direction', () => {
  const a = tool({ properties: { id: { type: 'integer' }, title: {} }, required: ['id'] }, true);
  const b = tool({ properties: { id: { type: 'number' } } }, true);
  expect(diff(a, b).summary).toEqual({ breaking: 3, warning: 0, safe: 0 });
  expect(diff(b, a).summary.safe).toBe(3);
  expect(diff(tool({ enum: [1] }, true), tool({ enum: [1, 2] }, true)).summary.breaking).toBe(1);
});
test('identities, prompt arguments, annotations and policy apply before reporting', () => {
  const empty = snapshot({ tools: [] });
  const a = snapshot({
    tools: [{ name: 'a', inputSchema: {}, description: 'Fetch users' }],
    resources: [{ name: 'test', uri: 'mcp://a' }],
    prompts: [{ name: 'p' }],
  });
  expect(diff(a, empty).summary.breaking).toBe(3);
  expect(diff(empty, a).summary.safe).toBe(3);
  const b = snapshot({
    ...a,
    tools: [{ ...a.tools[0], description: 'Delete items', annotations: { deprecated: true } }],
    prompts: [{ name: 'p', arguments: [{ name: 'target', required: true }] }],
  });
  expect(diff(a, b).summary).toEqual({ breaking: 1, warning: 2, safe: 0 });
  expect(
    diff(a, b, { strict: true, ignoreDescriptions: true, allowPaths: ['/prompts/p'] }).summary,
  ).toEqual({ breaking: 1, warning: 0, safe: 0 });
  expect(diff(a, empty, { allowPaths: ['/resources/mcp:~1~1a'] }).summary.breaking).toBe(2);
});
test('formatters carry severity, escape untrusted metadata and provide machine-readable locations', () => {
  const a = snapshot({ tools: [{ name: 'foo|<x>\n::warning::bad', inputSchema: {} }] });
  const result = diff(a, snapshot({ tools: [] }));
  expect(JSON.parse(format(result, 'json'))).toEqual(result);
  const sarif = JSON.parse(format(result, 'sarif'));
  expect(sarif.version).toBe('2.1.0');
  expect(sarif.runs[0].results[0]).toMatchObject({
    level: 'error',
    ruleId: 'tool.removed',
    locations: [{ physicalLocation: { artifactLocation: { uri: 'mcp-contract.lock.json' } } }],
  });
  expect(format(result, 'markdown')).toContain('foo\\|&lt;x&gt;');
  expect(format(result, 'github')).toMatch(/^::error .*%0A::warning::bad/);
  expect(format(result, 'text', true)).toContain('\x1b[31m');
});
