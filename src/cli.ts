#!/usr/bin/env bun
import { parseArgs } from 'node:util';
import { rename, rm } from 'node:fs/promises';
import { diff, format, formats, introspect, object, policy, type Format, type Source } from './engine';

const help = `mcp-contract snapshot (--cmd COMMAND | --url URL | --file FILE) [-o mcp-contract.lock.json]
mcp-contract diff BASELINE CURRENT [--format text|markdown|json|sarif|github]
mcp-contract check BASELINE (--cmd COMMAND | --url URL | --file FILE)
  [--fail-on breaking|warning] [--push-url RUNS_URL --token TOKEN]
Diff and check: --format, --policy FILE, --strict, --ignore-descriptions, --allow-path POINTER (repeatable)
Use MCP_CONTRACT_TOKEN for uploads and MCP_SERVER_TOKEN for server authentication.`;

async function main() {
  const {
    values: v,
    positionals: [action, base, current, ...rest],
  } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      cmd: { type: 'string' },
      url: { type: 'string' },
      file: { type: 'string' },
      output: { type: 'string', short: 'o' },
      format: { type: 'string', default: 'text' },
      policy: { type: 'string' },
      strict: { type: 'boolean' },
      'ignore-descriptions': { type: 'boolean' },
      'allow-path': { type: 'string', multiple: true },
      'fail-on': { type: 'string', default: 'breaking' },
      'push-url': { type: 'string' },
      token: { type: 'string' },
    },
  });
  if (v.help || !action) {
    console.log(help);
    return 0;
  }
  if (
    !['snapshot', 'diff', 'check'].includes(action) ||
    rest.length ||
    (action === 'snapshot' ? base : !base) ||
    (action === 'diff' ? !current : current)
  )
    throw Error(help);
  if ([v.cmd, v.url, v.file].filter(Boolean).length !== (action === 'diff' ? 0 : 1))
    throw Error('Specify exactly one discovery source');
  if (!formats.some((k) => k === v.format) || !['breaking', 'warning'].includes(v['fail-on']))
    throw Error('Unknown format or fail-on level');
  const source: Source = v.cmd
    ? { cmd: v.cmd }
    : v.url
      ? {
          url: v.url,
          headers: process.env.MCP_SERVER_TOKEN
            ? { Authorization: `Bearer ${process.env.MCP_SERVER_TOKEN}` }
            : undefined,
        }
      : { file: v.file ?? current };
  if (action === 'snapshot') {
    const lock = await introspect(source);
    const path = v.output ?? 'mcp-contract.lock.json';
    const temp = `${path}.${crypto.randomUUID()}.tmp`;
    try {
      await Bun.write(temp, JSON.stringify(lock, null, 2) + '\n');
      await rename(temp, path);
    } finally {
      await rm(temp, { force: true });
    }
    console.log(`${lock.digest}  ${path}`);
    return 0;
  }
  const config = v.policy ? policy(await Bun.file(v.policy).json()) : {};
  if (v.strict) config.strict = true;
  if (v['ignore-descriptions']) config.ignoreDescriptions = true;
  if (v['allow-path']) config.allowPaths = [...(config.allowPaths ?? []), ...v['allow-path']];
  const baseline = await introspect({ file: base });
  const contract = await introspect(source);
  const report = diff(baseline, contract, policy(config));
  console.log(format(report, v.format as Format, !!process.stdout.isTTY && !process.env.NO_COLOR, base));
  if (action === 'diff') return 0;
  let failed = report.summary.breaking || (v['fail-on'] === 'warning' && report.summary.warning);
  if (v['push-url']) {
    const token = v.token || process.env.MCP_CONTRACT_TOKEN;
    if (!token) throw Error('Upload requires MCP_CONTRACT_TOKEN or --token');
    const res = await fetch(v['push-url'], {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseline, contract, revision: process.env.GITHUB_SHA }),
    });
    if (!res.ok) throw Error(`Run upload failed: HTTP ${res.status}`);
    const run = await res.json();
    if (
      !object(run) ||
      !object(run.summary) ||
      typeof run.summary.breaking !== 'number' ||
      typeof run.summary.warning !== 'number'
    )
      throw Error('Invalid run upload response');
    failed ||= run.summary.breaking || (v['fail-on'] === 'warning' && run.summary.warning);
    console.error(`Hosted policy: ${run.summary.breaking} breaking, ${run.summary.warning} warning`);
  }
  return failed ? 1 : 0;
}
if (import.meta.main) {
  try {
    process.exitCode = await main();
  } catch (e) {
    console.error(
      'mcp-contract:',
      (e instanceof Error ? e.message : String(e)).replace(/[\r\n\x1b]/g, ' '),
    );
    process.exitCode = 2;
  }
}
