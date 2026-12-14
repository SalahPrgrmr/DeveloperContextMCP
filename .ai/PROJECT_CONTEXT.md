# Project Context

This project is a TypeScript MCP server for exposing developer context and project utilities to MCP clients.

## Current state

- The MCP server entry point is `src/index.ts`.
- The server currently exposes project-context reading and project-file filename search tools.
- The project targets Node.js 20 or newer and uses TypeScript with strict compiler settings.
- Feature-specific modules are organized under `src/core`, `src/tools`, and `src/resources`.
- Project templates are stored under `templates`.
