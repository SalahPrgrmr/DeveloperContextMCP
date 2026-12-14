# MCP tools

The first release exposes `project_info`, `get_project_context`, `list_project_files`, `search_code`, `read_project_file`, `save_memory`, `search_memory`, `create_task`, `list_tasks`, `update_task`, and `git_status`.

The server is read-oriented for files. Memory and task changes are explicit tools; arbitrary file edits and shell execution are not exposed.
