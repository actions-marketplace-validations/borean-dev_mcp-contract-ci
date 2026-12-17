import { expect, test } from 'bun:test';
import { introspect } from '../src/engine';
const cmd = 'bun test/fixtures/stdio.ts';
test('stdio discovers all capabilities across cursors and ignores unrelated notifications', async () => {
  const lock = await introspect({ cmd });
  expect(lock.tools.map((t) => t.name)).toEqual(['archive', 'search']);
  expect(lock.tools[1].annotations?.readOnlyHint).toBe(true);
  expect(lock.prompts[0].arguments?.[0].required).toBe(true);
  expect(lock.resources[0].uri).toBe('catalog://latest');
  await expect(introspect({ cmd: cmd + ' fail' })).rejects.toThrow('discovery refused');
  await expect(introspect({ cmd: 'sleep 5' }, 100)).rejects.toThrow(/timed out/);
});
test('HTTP negotiates a session and protocol, supports SSE and only lists advertised capabilities', async () => {
  const methods: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      if (req.method === 'DELETE') return new Response(null, { status: 204 });
      const { method, id } = (await req.json()) as { method: string; id?: number };
      methods.push(method);
      if (method === 'initialize')
        return Response.json(
          { jsonrpc: '2.0', id, result: { capabilities: { tools: {} }, protocolVersion: '2025-03-26' } },
          { headers: { 'mcp-session-id': 'abc' } },
        );
      if (
        req.headers.get('mcp-session-id') !== 'abc' ||
        req.headers.get('mcp-protocol-version') !== '2025-03-26'
      )
        return new Response(null, { status: 403 });
      if (!id) return new Response(null, { status: 202 });
      const data = JSON.stringify({
        jsonrpc: '2.0',
        id,
        result: { tools: [{ name: 'get', inputSchema: {} }] },
      });
      return new Response(`: comment\r\n\r\ndata: ${data}\r\n\r\n`, {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    },
  });
  try {
    expect((await introspect({ url: server.url.href })).tools[0].name).toBe('get');
    expect(methods).toEqual(['initialize', 'notifications/initialized', 'tools/list']);
  } finally {
    server.stop(true);
  }
});
