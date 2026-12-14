import { createServer } from "node:http";
import { mkdirSync } from "node:fs";
import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import Database from "better-sqlite3";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { toNodeHandler, localhostHostValidation, localhostOriginValidation } from "@modelcontextprotocol/node";
import * as z from "zod/v4";

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(process.env.PROJECT_ROOT || process.cwd());
const DB_PATH = path.resolve(process.env.UDMCP_DB || path.join(process.env.USERPROFILE || process.cwd(), ".universal-dev-mcp", "memory.sqlite"));
const IGNORED = new Set(["node_modules", ".git", "vendor", "dist", "build", ".next", ".venv", "venv", "coverage", "__pycache__"]);
const SECRET_NAME = /(^|\/)\.env($|\.)|(^|\/)(id_rsa|id_ed25519|credentials|secrets?)($|\.)|\.(pem|key|p12|pfx)$/i;
const TEXT_EXT = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".md", ".txt", ".php", ".py", ".cs", ".sql", ".html", ".css", ".scss", ".yml", ".yaml", ".xml", ".dart", ".java", ".go", ".rs", ".sh", ".ps1"]);

mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.exec(`
CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, root_path TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS memories (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, kind TEXT NOT NULL, content TEXT NOT NULL, tags TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS idx_memories_project_created ON memories(project_id, created_at DESC);
CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS idx_tasks_project_status ON tasks(project_id, status, updated_at DESC);
`);

const now = () => new Date().toISOString();
const projectName = path.basename(ROOT);
const existing = db.prepare("SELECT id FROM projects WHERE root_path = ?").get(ROOT) as { id: string } | undefined;
const PROJECT_ID = existing?.id ?? randomUUID();
if (!existing) db.prepare("INSERT INTO projects(id,name,root_path,created_at,updated_at) VALUES(?,?,?,?,?)").run(PROJECT_ID, projectName, ROOT, now(), now());
else db.prepare("UPDATE projects SET name=?, updated_at=? WHERE id=?").run(projectName, now(), PROJECT_ID);

function textResult(text: string) { return { content: [{ type: "text" as const, text }] }; }

function safePath(relativePath: string): string {
  const candidate = path.resolve(ROOT, relativePath);
  const relative = path.relative(ROOT, candidate);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Path is outside the configured project root.");
  const rel = relative.replaceAll("\\", "/");
  if (SECRET_NAME.test(rel) || SECRET_NAME.test(path.basename(candidate))) throw new Error("Access to secret-like files is blocked.");
  return candidate;
}

async function verifyRealPath(candidate: string): Promise<void> {
  const realRoot = await fs.realpath(ROOT);
  const real = await fs.realpath(candidate);
  const relative = path.relative(realRoot, real);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Resolved path escapes the configured project root.");
}

async function walk(dir: string, out: string[], max: number): Promise<void> {
  if (out.length >= max) return;
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (out.length >= max) break;
    if (entry.isDirectory() && IGNORED.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(ROOT, full);
    if (SECRET_NAME.test(rel.replaceAll("\\", "/")) || entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) await walk(full, out, max);
    else if (entry.isFile()) out.push(rel);
  }
}

function saveMemory(kind: string, content: string, tags = ""): string {
  const id = randomUUID();
  db.prepare("INSERT INTO memories(id,project_id,kind,content,tags,created_at) VALUES(?,?,?,?,?,?)").run(id, PROJECT_ID, kind, content, tags, now());
  return id;
}

function buildServer() {
  const server = new McpServer({ name: "universal-developer-mcp", version: "1.0.0" });

  server.registerTool("project_info", { description: "Return configured project information and key markers.", inputSchema: z.object({}) }, async () => {
    const markers = ["package.json", "composer.json", "pyproject.toml", "requirements.txt", "Cargo.toml", "go.mod", "pubspec.yaml", "AGENTS.md", ".ai/PROJECT_CONTEXT.md"];
    const found = (await Promise.all(markers.map(async marker => await fs.access(path.join(ROOT, marker)).then(() => marker).catch(() => undefined)))).filter((marker): marker is string => marker !== undefined);
    found.push(...(await fs.readdir(ROOT).catch(() => [] as string[])).filter(entry => entry.endsWith(".sln")));
    let packageName = "";
    try { packageName = JSON.parse(await fs.readFile(path.join(ROOT, "package.json"), "utf8")).name ?? ""; } catch { /* optional */ }
    return textResult(JSON.stringify({ project: projectName, root: ROOT, projectId: PROJECT_ID, packageName, markers: found, database: DB_PATH }, null, 2));
  });

  server.registerTool("get_project_context", { description: "Read project guidance and architecture notes.", inputSchema: z.object({ max_chars: z.number().int().min(1000).max(40000).default(24000) }) }, async ({ max_chars }) => {
    const names = ["AGENTS.md", ".ai/PROJECT_CONTEXT.md", ".ai/ARCHITECTURE.md", ".ai/CODING_RULES.md", ".ai/DATABASE_SCHEMA.md", ".ai/API_DOCUMENTATION.md", ".ai/CURRENT_TASKS.md"];
    const sections: string[] = [];
    for (const name of names) { try { sections.push(`\n--- ${name} ---\n${await fs.readFile(safePath(name), "utf8")}`); } catch { /* missing or blocked file */ } }
    return textResult(sections.join("\n").slice(0, max_chars) || "No project context files found.");
  });

  server.registerTool("list_project_files", { description: "List non-ignored project files.", inputSchema: z.object({ max_results: z.number().int().min(1).max(500).default(150) }) }, async ({ max_results }) => {
    const results: string[] = []; await walk(ROOT, results, max_results); return textResult(results.join("\n") || "No files found.");
  });

  server.registerTool("search_code", { description: "Search text in source files under the configured root.", inputSchema: z.object({ query: z.string().min(1).max(300), max_results: z.number().int().min(1).max(100).default(30) }) }, async ({ query, max_results }) => {
    const files: string[] = []; await walk(ROOT, files, 3000); const hits: string[] = [];
    for (const rel of files) { if (hits.length >= max_results || !TEXT_EXT.has(path.extname(rel).toLowerCase())) continue; try { const full = safePath(rel); if ((await fs.stat(full)).size > 500_000) continue; const lines = (await fs.readFile(full, "utf8")).split(/\r?\n/); for (let i = 0; i < lines.length && hits.length < max_results; i++) if (lines[i]!.toLowerCase().includes(query.toLowerCase())) hits.push(`${rel}:${i + 1}: ${lines[i]!.trim().slice(0, 300)}`); } catch { /* unreadable or binary file */ } }
    return textResult(hits.join("\n") || "No matches found.");
  });

  server.registerTool("read_project_file", { description: "Read one bounded text file inside the project.", inputSchema: z.object({ relative_path: z.string().min(1) }) }, async ({ relative_path }) => {
    try { const full = safePath(relative_path); await verifyRealPath(full); const stat = await fs.stat(full); if (!stat.isFile()) throw new Error("Path is not a file."); if (stat.size > 200_000) throw new Error("File exceeds the 200 KB read limit."); return textResult(await fs.readFile(full, "utf8")); } catch (error) { return textResult(`Read blocked or failed: ${error instanceof Error ? error.message : String(error)}`); }
  });

  server.registerTool("save_memory", { description: "Save durable project-specific information in SQLite.", inputSchema: z.object({ kind: z.string().min(1).max(50), content: z.string().min(1).max(12000), tags: z.string().max(500).default("") }) }, async ({ kind, content, tags }) => textResult(`Memory saved. id=${saveMemory(kind, content, tags)}`));
  server.registerTool("search_memory", { description: "Search persistent project memories.", inputSchema: z.object({ query: z.string().min(1).max(300), limit: z.number().int().min(1).max(50).default(10) }) }, async ({ query, limit }) => { const q = `%${query}%`; const rows = db.prepare("SELECT id,kind,content,tags,created_at FROM memories WHERE project_id=? AND (content LIKE ? OR kind LIKE ? OR tags LIKE ?) ORDER BY created_at DESC LIMIT ?").all(PROJECT_ID, q, q, q, limit); return textResult(rows.length ? JSON.stringify(rows, null, 2) : "No matching memories found."); });
  server.registerTool("create_task", { description: "Create a persistent development task.", inputSchema: z.object({ title: z.string().min(1).max(300), notes: z.string().max(5000).default("") }) }, async ({ title, notes }) => { const id = randomUUID(); const stamp = now(); db.prepare("INSERT INTO tasks(id,project_id,title,status,notes,created_at,updated_at) VALUES(?,?,?,'open',?,?,?)").run(id, PROJECT_ID, title, notes, stamp, stamp); return textResult(`Task created. id=${id}`); });
  server.registerTool("list_tasks", { description: "List project tasks.", inputSchema: z.object({ status: z.enum(["open", "in_progress", "done", "all"]).default("open"), limit: z.number().int().min(1).max(100).default(30) }) }, async ({ status, limit }) => { const rows = status === "all" ? db.prepare("SELECT id,title,status,notes,created_at,updated_at FROM tasks WHERE project_id=? ORDER BY updated_at DESC LIMIT ?").all(PROJECT_ID, limit) : db.prepare("SELECT id,title,status,notes,created_at,updated_at FROM tasks WHERE project_id=? AND status=? ORDER BY updated_at DESC LIMIT ?").all(PROJECT_ID, status, limit); return textResult(rows.length ? JSON.stringify(rows, null, 2) : "No tasks found."); });
  server.registerTool("update_task", { description: "Update a task status or notes.", inputSchema: z.object({ id: z.string().uuid(), status: z.enum(["open", "in_progress", "done"]).optional(), notes: z.string().max(5000).optional() }) }, async ({ id, status, notes }) => { if (!db.prepare("SELECT id FROM tasks WHERE id=? AND project_id=?").get(id, PROJECT_ID)) return textResult("Task not found in this project."); if (status !== undefined) db.prepare("UPDATE tasks SET status=?,updated_at=? WHERE id=? AND project_id=?").run(status, now(), id, PROJECT_ID); if (notes !== undefined) db.prepare("UPDATE tasks SET notes=?,updated_at=? WHERE id=? AND project_id=?").run(notes, now(), id, PROJECT_ID); return textResult("Task updated."); });
  server.registerTool("git_status", { description: "Return git status for the configured project using a fixed command.", inputSchema: z.object({}) }, async () => { try { const { stdout } = await execFileAsync("git", ["status", "--short", "--branch"], { cwd: ROOT, timeout: 5000, windowsHide: true, maxBuffer: 100_000 }); return textResult(String(stdout) || "Git working tree is clean."); } catch (error) { return textResult(`Git status unavailable: ${error instanceof Error ? error.message : String(error)}`); } });
  return server;
}

async function runHttp() {
  const token = process.env.MCP_BEARER_TOKEN;
  if (!token || token.length < 24) throw new Error("Set MCP_BEARER_TOKEN to a random secret of at least 24 characters before starting HTTP mode.");
  const host = process.env.MCP_HOST || "127.0.0.1";
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) throw new Error("HTTP mode is loopback-only by default.");
  const port = Number(process.env.MCP_PORT || 8765);
  const handler = createMcpHandler(() => buildServer()); const nodeHandler = toNodeHandler(handler);
  const validateHost = localhostHostValidation(); const validateOrigin = localhostOriginValidation();
  const httpServer = createServer((req, res) => { if (!validateHost(req, res) || !validateOrigin(req, res)) return; if (req.url?.startsWith("/mcp") && req.headers.authorization !== `Bearer ${token}`) { res.writeHead(401, { "WWW-Authenticate": "Bearer" }); res.end("Unauthorized"); return; } void nodeHandler(req as Parameters<typeof nodeHandler>[0], res as Parameters<typeof nodeHandler>[1]); });
  httpServer.listen(port, host, () => process.stderr.write(`Universal Developer MCP listening at http://${host}:${port}/mcp\n`));
  const stop = async () => { httpServer.close(); await handler.close(); db.close(); process.exit(0); }; process.on("SIGINT", () => void stop()); process.on("SIGTERM", () => void stop());
}

if (process.argv.includes("--http")) await runHttp(); else serveStdio(() => buildServer());
