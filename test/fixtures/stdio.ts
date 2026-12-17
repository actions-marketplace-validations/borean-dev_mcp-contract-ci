import { createInterface } from 'node:readline';

let phase = 'start';
for await (const line of createInterface({ input: process.stdin })) {
  const { jsonrpc, method, id, params } = JSON.parse(line);
  if (jsonrpc !== '2.0') process.exit(2);
  let result;
  if (method === 'initialize' && phase === 'start' && params.clientInfo) {
    phase = 'initialized';
    result = {
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {}, resources: {}, prompts: {} },
      serverInfo: { name: 'catalog', version: '1' },
    };
  } else if (phase === 'initialized' && method === 'notifications/initialized' && id === undefined) {
    phase = 'ready';
    continue;
  } else if (phase !== 'ready') process.exit(3);
  else if (method === 'tools/list') {
    if (process.argv.includes('fail')) {
      console.log(
        JSON.stringify({ jsonrpc, id, error: { code: -32000, message: 'discovery refused' } }),
      );
      continue;
    }
    console.log(JSON.stringify({ jsonrpc, method: 'notifications/tools/list_changed' }));
    result =
      params.cursor === 'page2'
        ? { tools: [{ name: 'archive', inputSchema: {} }] }
        : {
            tools: [
              {
                name: 'search',
                inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
                outputSchema: { type: 'object' },
                annotations: { readOnlyHint: true },
              },
            ],
            nextCursor: 'page2',
          };
  } else if (method === 'resources/list')
    result = { resources: [{ uri: 'catalog://latest', name: 'latest' }] };
  else if (method === 'prompts/list')
    result = { prompts: [{ name: 'summarize', arguments: [{ name: 'query', required: true }] }] };
  else process.exit(4);
  console.log(JSON.stringify({ jsonrpc, id, result }));
}
