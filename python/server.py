from __future__ import annotations

import json
import os
import re
import sqlite3
import subprocess
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator

from mcp.server import MCPServer

ROOT = Path(os.environ.get("PROJECT_ROOT", os.getcwd())).resolve()
DB_PATH = Path(os.environ.get("UDMCP_DB", Path.home() / ".universal-dev-mcp" / "memory.sqlite")).resolve()
DB_PATH.parent.mkdir(parents=True, exist_ok=True)
IGNORED = {"node_modules", ".git", "vendor", "dist", "build", ".next", ".venv", "venv", "coverage", "__pycache__"}
SECRET_RE = re.compile(r"(^|/)\.env($|\.)|(^|/)(id_rsa|id_ed25519|credentials|secrets?)($|\.)|\.(pem|key|p12|pfx)$", re.I)
TEXT_EXT = {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".md", ".txt", ".php", ".py", ".cs", ".sql", ".html", ".css", ".scss", ".yml", ".yaml", ".xml", ".dart", ".java", ".go", ".rs", ".sh", ".ps1"}


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def connect() -> sqlite3.Connection:
    con = sqlite3.connect(DB_PATH, timeout=10)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA journal_mode=WAL")
    con.execute("PRAGMA foreign_keys=ON")
    con.executescript("""
    CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, root_path TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS memories (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, kind TEXT NOT NULL, content TEXT NOT NULL, tags TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS idx_memories_project_created ON memories(project_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS idx_tasks_project_status ON tasks(project_id, status, updated_at DESC);
    """)
    return con


@contextmanager
def db_session() -> Iterator[sqlite3.Connection]:
    con = connect()
    try:
        with con:
            yield con
    finally:
        con.close()


with db_session() as con:
    row = con.execute("SELECT id FROM projects WHERE root_path=?", (str(ROOT),)).fetchone()
    PROJECT_ID = row["id"] if row else str(uuid.uuid4())
    if row:
        con.execute("UPDATE projects SET name=?,updated_at=? WHERE id=?", (ROOT.name, now(), PROJECT_ID))
    else:
        con.execute("INSERT INTO projects VALUES(?,?,?,?,?)", (PROJECT_ID, ROOT.name, str(ROOT), now(), now()))


def safe_path(relative_path: str) -> Path:
    candidate = (ROOT / relative_path).resolve()
    if candidate != ROOT and ROOT not in candidate.parents:
        raise ValueError("Path is outside the configured project root.")
    rel = candidate.relative_to(ROOT).as_posix() if candidate != ROOT else ""
    if SECRET_RE.search(rel) or SECRET_RE.search(candidate.name):
        raise ValueError("Access to secret-like files is blocked.")
    return candidate


def walk_files(max_results: int = 150) -> list[str]:
    results: list[str] = []
    for current, dirs, names in os.walk(ROOT, followlinks=False):
        dirs[:] = [d for d in dirs if d not in IGNORED and not (Path(current) / d).is_symlink()]
        for name in names:
            if len(results) >= max_results:
                return results
            full = Path(current) / name
            rel = full.relative_to(ROOT).as_posix()
            if SECRET_RE.search(rel) or full.is_symlink():
                continue
            results.append(rel)
    return results


mcp = MCPServer("universal-developer-mcp", instructions="Inspect project context before making assumptions. Never expose secrets. Use project-scoped persistent memory and tasks.")


@mcp.tool()
def project_info() -> str:
    """Return the configured project root, detected markers, and project ID."""
    markers = ["package.json", "composer.json", "pyproject.toml", "requirements.txt", "Cargo.toml", "go.mod", "pubspec.yaml", "AGENTS.md", ".ai/PROJECT_CONTEXT.md"]
    found = [m for m in markers if (ROOT / m).exists()]
    found.extend(p.name for p in ROOT.glob("*.sln"))
    package_name = ""
    try:
        package_name = json.loads((ROOT / "package.json").read_text(encoding="utf-8")).get("name", "")
    except (OSError, ValueError):
        pass
    return json.dumps({"project": ROOT.name, "root": str(ROOT), "project_id": PROJECT_ID, "package_name": package_name, "markers": found, "database": str(DB_PATH)}, ensure_ascii=False, indent=2)


@mcp.tool()
def get_project_context(max_chars: int = 24000) -> str:
    """Read AGENTS.md and selected .ai documentation files."""
    names = ["AGENTS.md", ".ai/PROJECT_CONTEXT.md", ".ai/ARCHITECTURE.md", ".ai/CODING_RULES.md", ".ai/DATABASE_SCHEMA.md", ".ai/API_DOCUMENTATION.md", ".ai/CURRENT_TASKS.md"]
    sections: list[str] = []
    for name in names:
        try:
            p = safe_path(name)
            if p.is_file():
                sections.append(f"\n--- {name} ---\n{p.read_text(encoding='utf-8')}")
        except (OSError, ValueError):
            continue
    return "\n".join(sections)[:max(1000, min(max_chars, 40000))] or "No project context files found."


@mcp.tool()
def list_project_files(max_results: int = 150) -> str:
    """List project files while excluding dependencies, secrets, and symlinks."""
    return "\n".join(walk_files(max(1, min(max_results, 500)))) or "No files found."


@mcp.tool()
def search_code(query: str, max_results: int = 30) -> str:
    """Search text in source files under the configured project root."""
    if not query.strip():
        return "Query cannot be empty."
    hits: list[str] = []
    for rel in walk_files(3000):
        if len(hits) >= max(1, min(max_results, 100)) or Path(rel).suffix.lower() not in TEXT_EXT:
            continue
        try:
            p = safe_path(rel)
            if p.stat().st_size > 500_000:
                continue
            for line_number, line in enumerate(p.read_text(encoding="utf-8").splitlines(), 1):
                if query.casefold() in line.casefold():
                    hits.append(f"{rel}:{line_number}: {line.strip()[:300]}")
                    if len(hits) >= max(1, min(max_results, 100)):
                        break
        except (OSError, UnicodeError, ValueError):
            continue
    return "\n".join(hits) or "No matches found."


@mcp.tool()
def read_project_file(relative_path: str) -> str:
    """Read one bounded text file inside the project."""
    try:
        p = safe_path(relative_path)
        if not p.is_file():
            return "Path is not a file."
        if p.stat().st_size > 200_000:
            return "File exceeds the 200 KB read limit."
        return p.read_text(encoding="utf-8")
    except (OSError, UnicodeError, ValueError) as exc:
        return f"Read blocked or failed: {exc}"


@mcp.tool()
def save_memory(kind: str, content: str, tags: str = "") -> str:
    """Save a durable project-specific note in SQLite."""
    memory_id = str(uuid.uuid4())
    with db_session() as con:
        con.execute("INSERT INTO memories VALUES(?,?,?,?,?,?)", (memory_id, PROJECT_ID, kind[:50], content[:12000], tags[:500], now()))
    return f"Memory saved. id={memory_id}"


@mcp.tool()
def search_memory(query: str, limit: int = 10) -> str:
    """Search persistent project memories using SQLite text matching."""
    q = f"%{query}%"
    with db_session() as con:
        rows = con.execute("SELECT id,kind,content,tags,created_at FROM memories WHERE project_id=? AND (content LIKE ? OR kind LIKE ? OR tags LIKE ?) ORDER BY created_at DESC LIMIT ?", (PROJECT_ID, q, q, q, max(1, min(limit, 50)))).fetchall()
    return json.dumps([dict(row) for row in rows], ensure_ascii=False, indent=2) if rows else "No matching memories found."


@mcp.tool()
def create_task(title: str, notes: str = "") -> str:
    """Create a persistent development task."""
    task_id, stamp = str(uuid.uuid4()), now()
    with db_session() as con:
        con.execute("INSERT INTO tasks VALUES(?,?,?,'open',?,?,?)", (task_id, PROJECT_ID, title[:300], notes[:5000], stamp, stamp))
    return f"Task created. id={task_id}"


@mcp.tool()
def list_tasks(status: str = "open", limit: int = 30) -> str:
    """List tasks with status open, in_progress, done, or all."""
    with db_session() as con:
        if status == "all":
            rows = con.execute("SELECT id,title,status,notes,created_at,updated_at FROM tasks WHERE project_id=? ORDER BY updated_at DESC LIMIT ?", (PROJECT_ID, max(1, min(limit, 100)))).fetchall()
        else:
            rows = con.execute("SELECT id,title,status,notes,created_at,updated_at FROM tasks WHERE project_id=? AND status=? ORDER BY updated_at DESC LIMIT ?", (PROJECT_ID, status, max(1, min(limit, 100)))).fetchall()
    return json.dumps([dict(row) for row in rows], ensure_ascii=False, indent=2) if rows else "No tasks found."


@mcp.tool()
def update_task(task_id: str, status: str | None = None, notes: str | None = None) -> str:
    """Update a task status and/or notes."""
    if status is not None and status not in {"open", "in_progress", "done"}:
        return "Invalid status."
    with db_session() as con:
        if not con.execute("SELECT id FROM tasks WHERE id=? AND project_id=?", (task_id, PROJECT_ID)).fetchone():
            return "Task not found in this project."
        if status is not None:
            con.execute("UPDATE tasks SET status=?,updated_at=? WHERE id=?", (status, now(), task_id))
        if notes is not None:
            con.execute("UPDATE tasks SET notes=?,updated_at=? WHERE id=?", (notes[:5000], now(), task_id))
    return "Task updated."


@mcp.tool()
def git_status() -> str:
    """Run only git status --short --branch in the configured project."""
    try:
        result = subprocess.run(["git", "status", "--short", "--branch"], cwd=ROOT, capture_output=True, text=True, timeout=5, check=False)
        return result.stdout.strip() if result.returncode == 0 else (result.stderr.strip() or "Git status unavailable.")
    except (OSError, subprocess.TimeoutExpired) as exc:
        return f"Git status unavailable: {exc}"


if __name__ == "__main__":
    transport = os.environ.get("MCP_TRANSPORT", "stdio").lower()
    if transport == "http":
        mcp.run(transport="streamable-http", host="127.0.0.1", port=int(os.environ.get("MCP_PORT", "8766")))
    else:
        mcp.run()
