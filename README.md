# Universal Developer MCP

TypeScript MCP server for project context, bounded file inspection, code search, persistent SQLite memory, task tracking, and fixed Git status checks.

## Install and build

```powershell
npm install
npm run build
```

## Local STDIO mode

```powershell
$env:PROJECT_ROOT = 'E:\\WWW\\DeveloperContextMCP'
$env:UDMCP_DB = "$env:USERPROFILE\\.universal-dev-mcp\\memory.sqlite"
npm start
```

## Local HTTP mode

```powershell
$env:PROJECT_ROOT = 'E:\\WWW\\DeveloperContextMCP'
$env:UDMCP_DB = "$env:USERPROFILE\\.universal-dev-mcp\\memory.sqlite"
$env:MCP_BEARER_TOKEN = 'REPLACE_WITH_AT_LEAST_24_RANDOM_CHARACTERS'
$env:MCP_HOST = '127.0.0.1'
$env:MCP_PORT = '8765'
npm run start:http
```

Endpoint: `http://127.0.0.1:8765/mcp`. Keep it local unless a secured TLS reverse proxy and authentication layer are configured.

## Python implementation

```powershell
py -3.11 -m venv .venv
.venv\\Scripts\\Activate.ps1
python -m pip install -r python\\requirements.txt
python python\\server.py
```

Set `PROJECT_ROOT` and `UDMCP_DB` before starting Python so both implementations use the same project and database.

See [docs/SECURITY.md](./docs/SECURITY.md), [docs/DATABASE_SCHEMA.md](./docs/DATABASE_SCHEMA.md), and [docs/TEST_PLAN.md](./docs/TEST_PLAN.md) for boundaries and verification steps.
