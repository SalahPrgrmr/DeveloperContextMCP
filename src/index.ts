
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod/v4";
import * as fs from "node:fs/promises";
import * as path from "node:path";

const ROOT = path.resolve(
  process.env.PROJECT_ROOT || process.cwd()
);

const server = new McpServer({
  name: "developer-context",
  version: "1.0.0"
});

// Tool 1: Read project context
server.registerTool(
  "get_project_context",
  {
    description: "Read the project context documentation",
    inputSchema: {}
  },
  async () => {
    const file = path.join(
      ROOT,
      ".ai",
      "PROJECT_CONTEXT.md"
    );

    try {
      const content = await fs.readFile(file, "utf8");

      return {
        content: [
          {
            type: "text" as const,
            text: content
          }
        ]
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text" as const,
            text: `PROJECT_CONTEXT.md was not found: ${
              error instanceof Error ? error.message : String(error)
            }`
          }
        ],
        isError: true
      };
    }
  }
);

// Tool 2: Search project files
server.registerTool(
  "search_project_files",
  {
    description: "Search filenames in the project",
    inputSchema: {
      query: z.string().min(1)
    }
  },
  async ({ query }) => {
    const results: string[] = [];

    const ignoredDirectories = new Set([
      "node_modules",
      ".git",
      "vendor",
      "dist",
      "build",
      ".next",
      ".venv"
    ]);

    async function scan(dir: string): Promise<void> {
      if (results.length >= 200) return;

      const entries = await fs.readdir(dir, {
        withFileTypes: true
      });

      for (const entry of entries) {
        if (results.length >= 200) break;

        if (
          entry.isDirectory() &&
          ignoredDirectories.has(entry.name)
        ) {
          continue;
        }

        const fullPath = path.join(dir, entry.name);

        if (entry.isDirectory()) {
          await scan(fullPath);
        } else if (
          entry.name.toLowerCase().includes(query.toLowerCase())
        ) {
          results.push(
            path.relative(ROOT, fullPath)
          );
        }
      }
    }

    try {
      await scan(ROOT);

      return {
        content: [
          {
            type: "text" as const,
            text: results.length
              ? results.join("\n")
              : "No matching files found."
          }
        ]
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text" as const,
            text: `Search failed: ${
              error instanceof Error ? error.message : String(error)
            }`
          }
        ],
        isError: true
      };
    }
  }
);

// Start MCP server
await serveStdio(() => server);
