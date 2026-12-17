import type { Report, Severity } from './diff';

export const formats = ['text', 'markdown', 'json', 'sarif', 'github'] as const;
export type Format = (typeof formats)[number];
const colors = { breaking: 31, warning: 33, safe: 32 };
const levels = { breaking: 'error', warning: 'warning', safe: 'note' };
const md = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(/[\\|`*_\[\]]/g, '\\$&')
    .replace(/[\r\n]+/g, ' ');
const command = (s: string) => s.replaceAll('%', '%25').replaceAll('\n', '%0A').replaceAll('\r', '%0D');
export function format(
  report: Report,
  kind: Format,
  ansi = false,
  file = 'mcp-contract.lock.json',
): string {
  const { summary: s, changes } = report;
  const counts = `${s.breaking} breaking · ${s.warning} warning · ${s.safe} safe`;
  switch (kind) {
    case 'json':
      return JSON.stringify(report, null, 2);
    case 'markdown':
      return [
        '## MCP Contract CI',
        '',
        `**${counts}**`,
        '',
        '| Severity | Path | Change |',
        '| --- | --- | --- |',
        ...changes.map((c) => `| ${c.severity.toUpperCase()} | ${md(c.path)} | ${md(c.message)} |`),
      ].join('\n');
    case 'github': {
      const name = command(file).replaceAll(':', '%3A').replaceAll(',', '%2C');
      return [
        ...changes
          .filter((c) => c.severity !== 'safe')
          .map(
            (c) =>
              `::${levels[c.severity]} file=${name},line=1,title=MCP ${c.rule}::${command(c.path + ': ' + c.message)}`,
          ),
        counts,
      ].join('\n');
    }
    case 'sarif':
      return JSON.stringify(
        {
          $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
          version: '2.1.0',
          runs: [
            {
              tool: {
                driver: {
                  name: 'MCP Contract CI',
                  rules: [...new Set(changes.map((c) => c.rule))].map((id) => ({ id })),
                },
              },
              results: changes.map((c) => ({
                ruleId: c.rule,
                level: levels[c.severity],
                message: { text: c.path + ': ' + c.message },
                locations: [
                  {
                    physicalLocation: {
                      artifactLocation: { uri: encodeURI(file) },
                      region: { startLine: 1 },
                    },
                  },
                ],
              })),
            },
          ],
        },
        null,
        2,
      );
    case 'text': {
      const label = (v: Severity) =>
        ansi ? `\x1b[${colors[v]}m${v.toUpperCase()}\x1b[0m` : v.toUpperCase();
      return [
        'MCP Contract CI — ' + counts,
        ...changes.map(
          (c) =>
            `${label(c.severity)}  ${(c.path + '  ' + c.message).replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')}`,
        ),
      ].join('\n');
    }
    default:
      throw Error(`Unknown format: ${kind}`);
  }
}
