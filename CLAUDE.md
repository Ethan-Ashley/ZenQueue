# ZenQueue

A lightweight, open-source web UI and task runner for Claude Code and Codex sessions on one dev box.

## Commands

Needs Node 25 or later (it runs the TypeScript server files directly and has SQLite built in) and tmux.

- `npm test`: server tests.
- `npm run typecheck`: type-check server, page, and tests.
- `npm run build`: build the page into `web/dist`, which the server serves.
- `npm run server`: start the server on 127.0.0.1:4500. It prints a link with the access token.
- `npm run dev`: server with restart on change, plus the page on 127.0.0.1:4501 with live reload.
- `bin/zq-service install | remove | print`: optional start at login (launchd on macOS, systemd user service on Linux). Not installed by default.
- `npm run hooks -- install | remove | print`: optional. Puts the report hooks into `~/.claude/settings.json` and `~/.codex/hooks.json`, so an agent started by hand in a session also reports status and is resumed. It keeps a copy of each file as `<file>.before-zenqueue`.
- `npm run lines`: line count for source files.

Settings: `ZQ_PORT` (default 4500), `ZQ_DATA_DIR` (default `~/.zenqueue`), `ZQ_TMUX_SOCKET` (default `zenqueue`; the tool's private tmux server, reached with `tmux -L zenqueue`).

App settings live in SQLite (`<data folder>/state.db`) and are configurable in the UI Settings panel (`defaultAgent`, `defaultFolder`, `maxConcurrentTasks`, `maxTasksPerRepo`, `useBundledSkills`). Optional dispatcher overrides live in `<data folder>/settings.json` (`restore`, `limitMinutes`, `startLimitSeconds`).

`bin/zq-report` is the report command and `bin/zq-task` creates queued tasks from scoping sessions. Shipped agent settings live in `server/agents.ts`; user overrides live in `<data folder>/agents.json`. Bundled workflow skills live in `skills/`.
