# Architecture

## Entry point

`src/index.ts` creates the MCP server, registers tools, and starts the stdio transport.

## Source layout

- `src/core`: shared project-management, context, and permission concerns.
- `src/tools`: MCP tools grouped by capability.
- `src/resources`: MCP resource implementations and project metadata providers.
- `src/config.ts`: shared application configuration.
- `templates`: project-specific context templates.

New functionality should reuse the existing server setup and remain isolated in the relevant module category.
