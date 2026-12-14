# Security

- File access is restricted to `PROJECT_ROOT`.
- Secret-like files, symbolic links, oversized reads, and path traversal are blocked.
- No arbitrary shell, file-write, or file-delete MCP tool is exposed.
- TypeScript HTTP mode requires a bearer token and binds to loopback by default.
- Keep SQLite on a local disk; do not expose it through a network share.
- Store provider API keys in the AI client secret store, never in project context files.
