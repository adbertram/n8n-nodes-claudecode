# n8n-nodes-claudecode

An n8n community node that runs Claude Code in non-interactive print mode.

## Requirements

- n8n with community nodes enabled
- Claude Code installed on the n8n host
- Claude Code authenticated on the n8n host, or an Anthropic API key configured in the node credentials

## Credentials

- **Claude Binary Path**: command or absolute path for the Claude Code binary. Default: `claude`
- **Run As User**: optional OS user to run Claude as through `sudo -u`
- **Config Directory**: optional directory passed as `CLAUDE_CONFIG_DIR`
- **OAuth Token**: optional long-lived token from `claude setup-token`. When set, the node passes it as `CLAUDE_CODE_OAUTH_TOKEN`. Needed when n8n runs as a daemon that cannot read the login keychain
- **API Key**: optional Anthropic API key. When set, the node passes it as `ANTHROPIC_API_KEY`

## Options

The node runs Claude Code with a fixed argument list, no shell interpolation, and ignored stdin. Options that accept multiple values use one entry per line:

- **Add Directories**
- **MCP Config**

Two options exist for running Claude Code as an untrusted agent:

- **Sandbox Profile**: a macOS `sandbox-exec` profile (SBPL). When set, Claude Code runs as `/usr/bin/sandbox-exec -p <profile> claude ...`, so it can write only where the profile allows. It cannot be combined with **Run As User**.
- **Environment Variables**: a JSON object of string variables, applied after the credential's own variables. Use it for a per-run `HOME`, `CLAUDE_CONFIG_DIR` or `TMPDIR`.

Every run gets its own process group. A timeout kills that whole group, and a CLI that exits while a descendant still holds its output gets five seconds before the group is killed, so the node stays running for exactly as long as the agent does. A failed run that continues on failure returns `error`, `exitCode`, `stdout`, `stderr` and `timedOut`.

`Input Format` is intentionally not exposed because this node sends the prompt as a CLI argument and does not stream stdin.

## Development

This package intentionally ships checked-in CommonJS runtime files. There is no TypeScript build step and no bundled toolchain dependency.

```bash
npm test
npm run pack:dry-run
```
