import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function cli(...args: string[]) {
  const child = Bun.spawn([process.execPath, 'src/cli.ts', ...args]);
  const [code, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, out, err };
}
test('CLI snapshots, reports without gating diff, and gates checks by policy and threshold', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'contract-'));
  const base = join(dir, 'base.json'),
    current = join(dir, 'current.json');
  try {
    const snap = await cli('snapshot', '--cmd', 'bun test/fixtures/stdio.ts', '-o', base);
    expect(snap.code, snap.err).toBe(0);
    const lock = await Bun.file(base).json();
    expect(lock.tools[1].name).toBe('search');
    lock.tools[1].description = 'new description';
    await Bun.write(current, JSON.stringify(lock));
    expect((await cli('check', base, '--file', current)).code).toBe(0);
    expect((await cli('check', base, '--file', current, '--fail-on', 'warning')).code).toBe(1);
    expect((await cli('check', base, '--file', current, '--strict', '--ignore-descriptions')).code).toBe(
      0,
    );
    await Bun.write(current, '{"tools":[]}');
    const report = await cli('diff', base, current, '--format', 'markdown');
    expect(report.code).toBe(0);
    expect(report.out).toContain('4 breaking');
    expect((await cli('check', base, '--file', current, '--format', 'github')).code).toBe(1);
    expect((await cli('check', base, '--file', current, '--cmd', 'false')).code).toBe(2);
    expect((await cli('check', base, '--file', current, '--fail-on', 'never')).code).toBe(2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
