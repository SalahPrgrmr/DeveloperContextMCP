# Test plan

1. Run `npm run build` and `npm test`.
2. Start TypeScript STDIO mode and call `project_info`.
3. Save and search a memory, then create and update a task.
4. Verify traversal and secret-file reads are blocked.
5. Start HTTP mode and verify missing or invalid bearer tokens return `401`.
6. Install Python requirements and repeat the memory/task checks against the same SQLite database.
