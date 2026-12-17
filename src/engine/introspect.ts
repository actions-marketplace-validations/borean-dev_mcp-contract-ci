import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { object, type Lock } from './contract';
import { snapshot } from './snapshot';

export type Source =
  | { file: string }
  | { cmd: string }
  | { url: string; headers?: Record<string, string> };
type Message = { jsonrpc: '2.0'; id?: number; method: string; params: Record<string, unknown> };
interface Transport {
  send(message: Message): Promise<unknown>;
  initialized?(protocol: string): void;
  close(): void;
}
function response(message: Message, packet: unknown) {
  if (!object(packet) || packet.jsonrpc !== '2.0' || packet.id !== message.id)
    throw Error(`Invalid JSON-RPC response to ${message.method}`);
  if (object(packet.error)) throw Error(`${message.method}: ${packet.error.message}`);
  if (!object(packet.result)) throw Error(`Missing result for ${message.method}`);
  return packet.result;
}
function stdio(cmd: string, signal: AbortSignal): Transport {
  const env = { ...process.env };
  for (const key of [
    'MCP_CONTRACT_TOKEN',
    'INPUT_TOKEN',
    'GITHUB_TOKEN',
    'STRIPE_SECRET_KEY',
    'POLAR_ACCESS_TOKEN',
  ])
    delete env[key];
  const group = process.platform !== 'win32';
  const child = spawn(cmd, { shell: true, stdio: ['pipe', 'pipe', 'inherit'], detached: group, env });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const stream = lines[Symbol.asyncIterator]();
  let failure: Error | undefined;
  child.on('error', (e) => {
    failure = e;
    lines.close();
  });
  child.stdin.on('error', (e) => {
    failure = e;
    lines.close();
  });
  const stop = () => {
    lines.close();
    child.stdin.destroy();
    child.stdout.destroy();
    if (group && child.pid) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e;
      }
    } else child.kill('SIGKILL');
  };
  signal.addEventListener('abort', stop, { once: true });
  return {
    async send(message) {
      if (failure) throw failure;
      child.stdin.write(JSON.stringify(message) + '\n');
      if (message.id === undefined) return;
      for (;;) {
        const { done, value } = await stream.next();
        if (done) throw failure ?? Error(`MCP server closed during ${message.method}`);
        if (!value.trim()) continue;
        const packet = JSON.parse(value);
        if (object(packet) && typeof packet.method === 'string') {
          if ('id' in packet)
            child.stdin.write(
              JSON.stringify({
                jsonrpc: '2.0',
                id: packet.id,
                ...(packet.method === 'ping'
                  ? { result: {} }
                  : { error: { code: -32601, message: 'Method not supported' } }),
              }) + '\n',
            );
          continue;
        }
        return packet;
      }
    },
    close() {
      signal.removeEventListener('abort', stop);
      if (!signal.aborted) stop();
    },
  };
}
async function eventStream(res: Response, id: number) {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw Error('MCP event stream ended before response');
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop()!;
      for (const event of events) {
        const data = event
          .split(/\r?\n/)
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5))
          .join('\n');
        if (!data) continue;
        const packet = JSON.parse(data);
        if (packet.id === id && !packet.method) return packet;
      }
    }
  } finally {
    await reader.cancel();
  }
}
function http(url: string, extra: Record<string, string> | undefined, signal: AbortSignal): Transport {
  if (!/^https?:$/.test(new URL(url).protocol)) throw Error('Expected an HTTP(S) endpoint');
  const headers = new Headers(extra);
  headers.set('Content-Type', 'application/json');
  headers.set('Accept', 'application/json, text/event-stream');
  return {
    async send(message) {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        signal,
        redirect: 'error',
        body: JSON.stringify(message),
      });
      if (!res.ok) {
        await res.body?.cancel();
        throw Error(`${message.method}: HTTP ${res.status}`);
      }
      const session = res.headers.get('mcp-session-id');
      if (session) headers.set('Mcp-Session-Id', session);
      if (message.id === undefined) return res.body?.cancel();
      return res.headers.get('content-type')?.includes('text/event-stream')
        ? eventStream(res, message.id)
        : res.json();
    },
    initialized(version) {
      headers.set('MCP-Protocol-Version', version);
    },
    close() {
      if (headers.has('mcp-session-id'))
        void fetch(url, {
          method: 'DELETE',
          headers,
          redirect: 'error',
          signal: AbortSignal.timeout(2000),
        }).then(
          (r) => r.body?.cancel(),
          () => undefined,
        );
    },
  };
}
export async function introspect(source: Source, timeoutMs = 30000): Promise<Lock> {
  if ('file' in source) return snapshot(await Bun.file(source.file).json());
  const signal = AbortSignal.timeout(timeoutMs);
  const transport =
    'cmd' in source ? stdio(source.cmd, signal) : http(source.url, source.headers, signal);
  let id = 0;
  async function request(method: string, params: Record<string, unknown> = {}) {
    const message: Message = { jsonrpc: '2.0', id: ++id, method, params };
    return response(message, await transport.send(message));
  }
  try {
    const init = await request('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'mcp-contract-ci', version: '1.0.0' },
    });
    transport.initialized?.(String(init.protocolVersion ?? '2025-11-25'));
    await transport.send({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
    const contract: Record<string, unknown[]> = { tools: [], resources: [], prompts: [] };
    for (const kind of Object.keys(contract)) {
      if (object(init.capabilities) && !(kind in init.capabilities)) continue;
      let cursor: string | undefined;
      const seen = new Set<string>();
      do {
        const page = await request(kind + '/list', cursor ? { cursor } : {});
        const items = page[kind];
        if (!Array.isArray(items)) throw Error(`Invalid ${kind}/list response`);
        for (const item of items) contract[kind].push(item);
        if (page.nextCursor === undefined || page.nextCursor === null) break;
        if (typeof page.nextCursor !== 'string' || !page.nextCursor || seen.has(page.nextCursor))
          throw Error('Invalid pagination cursor');
        seen.add(page.nextCursor);
        cursor = page.nextCursor;
      } while (cursor);
    }
    return snapshot(contract);
  } catch (error) {
    if (signal.aborted) throw Error(`MCP discovery timed out after ${timeoutMs}ms`);
    throw error;
  } finally {
    transport.close();
  }
}
