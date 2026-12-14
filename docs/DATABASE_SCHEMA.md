# Database schema

The TypeScript and Python implementations share SQLite tables:

- `projects`: registered project roots.
- `memories`: project-scoped durable notes.
- `tasks`: project-scoped development tasks.

Both implementations enable foreign keys and SQLite WAL mode. The schema is created idempotently at startup.
