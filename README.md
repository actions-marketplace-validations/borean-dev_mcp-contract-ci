# MCP Contract CI

**Snapshot Model Context Protocol (MCP) servers and catch breaking tool, prompt, and resource schema changes in CI before clients fail.**

- Interactive contract diff viewer & hosted history dashboard: **https://mcpcontract.borean.dev**
- Zero runtime dependencies. Supports stdio & HTTP MCP servers, policy rules, GitHub annotations, Markdown, JSON, and SARIF output.

## Quick Start

### Run with Bun
```bash
# 1. Record a baseline lockfile from your MCP server
bunx github:borean-dev/mcp-contract-ci snapshot --cmd "bun run server.ts" -o mcp-contract.lock.json

# 2. Check for breaking contract changes in CI
bunx github:borean-dev/mcp-contract-ci check mcp-contract.lock.json --cmd "bun run server.ts" --fail-on breaking
```

### Standalone Linux x64 Binary
Download `mcp-contract-linux-x64` from [Releases](https://github.com/borean-dev/mcp-contract-ci/releases/latest).

### GitHub Action
```yaml
- name: Gate MCP schema changes
  uses: borean-dev/mcp-contract-ci@v1
  with:
    baseline: mcp-contract.lock.json
    cmd: bun run src/mcp-server.ts
    fail-on: breaking
    format: github
```

## Hosted Contract History & Team Alerts
Track contract drift across branches and PRs with hosted workspaces at **https://mcpcontract.borean.dev** (`support@borean.dev`).

## License
MIT — Copyright (c) 2026 [Borea](https://borean.dev).
