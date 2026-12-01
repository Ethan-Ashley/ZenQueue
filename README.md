<p align="center">
  <img src="web/public/logo.png" alt="ZenQueue logo" width="84" />
</p>

# ZenQueue

A local-first web UI, task queue, and persistent terminal hub for running **Claude Code** and **Codex** sessions on your dev machine, organized by Project, Goal, and Task.

ZenQueue lets you organize work into projects and goals, scope tasks interactively with an agent, run queued tasks automatically in persistent `tmux` terminals, review pull requests from one dashboard, and open independent shells whenever you want direct control.

![ZenQueue board in Light Mode](docs/screenshots/board-light.jpg)

## Core Concepts

### Projects
A **Project** is a top-level umbrella for grouping related goals, tasks, and terminal sessions (for example, a product, client, or multi-repo initiative). A project is not locked to a single folder—tasks inside the same project can target different repositories, or no repository at all.

### Goals
A **Goal** is a high-level outcome inside a project (for example, "Redesign settings page"). Each goal has:
- Its own prioritized task queue and 4-column board (**Queued**, **Working**, **Review**, **Done**).
- Its own **Scope** button to brainstorm and generate tasks with an agent.
- Its own **Kick off / Pause** switch to run its queued tasks automatically.

You can also add standalone tasks directly under a project without attaching them to a goal.

### Tasks
A **Task** is a concrete unit of work with:
- **Title**, **Description**, and **Exit criteria**
- **Repository** (optional directory path with a clickable folder browser)
- **Agent** (`claude` or `codex`)

Click any task card to open its detail drawer (edit fields while queued, inspect its prompt/history, review PR links, or archive/delete). Click **Go to session** on an active card to jump straight to its live terminal.

### Independent Shell Sessions (`+ Shell`)
Every project in the sidebar has a **`+ Shell`** button. This opens a plain, standalone interactive terminal inside `tmux`—completely separate from the task queue. Use independent shells to:
- Run dev servers, git commands, tests, or one-off scripts.
- Start `claude` or `codex` manually in any folder and still track live agent status in the sidebar.
- Rename or delete sessions anytime from each session's gear icon.

## How the Workflow Works

```
[Project (umbrella)] ──► + Shell ──► Independent tmux terminal(s) (ad-hoc shells or manual agents)
        │
        ▼
[Goal (title, description)] ──► [Queued Tasks] (title, description, exit criteria, optional repo, agent)
                                      ▲                              │
                                      │ $ZQ_TASK                     │ Kick off (auto-run queue)
                            [Scope Session]                          │ or Start (one task)
                            (Claude / Codex)                         ▼
                            Uses bundled skills*:           [Worker Session in tmux]
                            • requirements-interviewer        1. Branch from main (when repo is set)
                            • researcher                      2. Implement / research (researcher*)
                            • architect                       3. Prune redundant tests (test-pruner*)
                            • design-review-council                  │
                                                                     ▼
                                                       ┌──► [Fresh Review Subagent] (whenever code changed)
                                                       │             │
                                                 fix ◄─┘ (findings)  │ (approved, up to 3 rounds;
                                                                     │  else $ZQ_REPORT blocked → Needs you)
                                                                     ▼
                                                       Push branch + `gh pr create` (when repo is set)
                                                                     │ $ZQ_REPORT done <PR URL or summary>
                                                                     ▼
                                                            [Review in UI]
                                                            (PR link + summary)
                                                              │            │
                                        Send back (feedback)  │            │ Mark Done
                                        ◄── wakes same session┘            ▼
                                                                        [Done]

  * Bundled workflow skills are enabled by default and can be toggled on/off in Settings.
```

1. **Create a project and goal:** Add a project from the sidebar (`+ New project`), then click `+ Goal` to define an outcome.
2. **Build the queue:** Add tasks manually with `+ Task`, or click **Scope** to open an interactive agent session. With bundled workflow skills enabled, Scope uses `requirements-interviewer` (and `researcher`, `architect`, and `design-review-council` when needed) to clarify a tight v1 scope before creating queued tasks directly via `$ZQ_TASK`. Reorder queued tasks anytime with `↑` / `↓`.
3. **Run tasks:**
   - Click **Kick off** on a goal (or project) to automatically start queued tasks in order up to your concurrency and per-repo limits. Click **Pause** to stop starting new tasks without interrupting tasks already running.
   - Click **Start** on an individual queued card to run that single task immediately.
   - Whenever an agent changes code (whether or not a repository path was set up front), it runs a fresh review subagent loop (up to 3 rounds) and can apply `test-pruner` before opening a PR and reporting `done`.
4. **Review and steer:** When an agent finishes, the task moves to **Review** with its PR link and summary. From either the task drawer or the live session top bar, you can:
   - Click **Mark Done** to complete the task and end its session.
   - Click **Send back**, describe the changes needed, and send the agent back to work in the same session.
   - Open the live terminal and type directly to the agent at any time.

## Task States & Colors

Task cards show a colored left bar whose color stays consistent across Dark Mode and Light Mode:

| State | Column | Left Bar | Meaning & Actions |
| --- | --- | --- | --- |
| **Queued** | Queued | Grey | Ready to run. Reorder (`↑`/`↓`), edit, **Start**, or **Cancel**. |
| **Working** | Working | Blue | Agent is actively running in a `tmux` session. **Go to session** or **Cancel**. |
| **Needs you** | Working | Amber | Agent is blocked, waiting for permission, ended its turn without reporting, or stopped after a reboot. Answer in the terminal and click **Continue**, **Mark Done**, or **Cancel**. |
| **Review** | Review | Amber | Agent reported `done` (with PR link or summary). **Mark Done**, **Send back**, or **Go to session**. |
| **Done** | Done | Green | Completed. **Archive** to clear the board. |
| **Canceled** | Done | Red | Canceled by you (session ended). **Archive** or **Delete**. |

The browser tab title also displays a counter—such as `(2) ZenQueue`—whenever tasks are waiting in **Needs you** or **Review**.

## Persistent Terminals & Agent Tracking

- **Real browser terminals:** Sessions run inside a private `tmux` server (`tmux -L zenqueue`) and stream to `xterm.js` over WebSocket. Standard mouse selection, scrolling, and copy/paste work with no `tmux` prefix keys.
- **Survives restarts and reboots:** Restarting the ZenQueue server keeps every `tmux` session alive. After a machine reboot, ZenQueue recreates sessions in their folders and resumes agent sessions automatically.
- **Live session status:** Sessions in the sidebar display the active agent logo (Claude Code or Codex) and real-time status (`Working`, `Waits for permission`, `Turn ended`, `Done`, `Blocked`, `Exited`).

## UI Features

- **Dark Mode & Light Mode:** Toggle between Dark Mode and a warm parchment-and-jade Light Mode at the bottom of the sidebar. Both the UI and the live `xterm.js` terminal switch immediately and persist in `localStorage`.
- **Archive & Unarchive:** Archive projects, goals, or tasks in any state to keep the board clean; toggle **Show Archived** to inspect or restore them.
- **Safe deletes:** Permanent deletes for projects, goals, tasks, and sessions require confirmation.

### Screenshots

**Dark Mode board & New task drawer**

![ZenQueue Dark Mode board and task drawer](docs/screenshots/board-dark.jpg)

**Embedded live terminal (`+ Shell` running Claude Code)**

![ZenQueue embedded terminal running Claude Code](docs/screenshots/terminal.png)

## Requirements

- **Node.js 25+** (runs TypeScript files directly and includes built-in `node:sqlite`)
- **tmux**
- At least one CLI agent installed (`claude` and/or `codex`)
- **GitHub CLI (`gh`)** authenticated if you want code tasks to open pull requests automatically

## Quick Start

1. Clone the repository and enter the directory:
   ```bash
   git clone https://github.com/Ethan-Ashley/ZenQueue.git
   cd ZenQueue
   ```
2. Install dependencies and build the web UI:
   ```bash
   npm install
   npm run build
   ```
3. Start the server:
   ```bash
   npm run server
   ```
4. Open the `http://127.0.0.1:4500/#token=...` URL printed in your terminal. The browser saves the token locally and strips it from the address bar.

> **Using Codex or hand-started agents?** Claude Code sessions launched by ZenQueue (Scope and Tasks) and the bundled workflow skills work out of the box with no home-directory edits. If you use **Codex**—or launch `claude` manually inside `+ Shell`—run `npm run hooks -- install` once so status reporting and resume work there too.

For UI development with live reload alongside a watching server:
```bash
npm run dev
```

To access ZenQueue running on a remote dev box, forward port `4500` over SSH:
```bash
ssh -L 4500:127.0.0.1:4500 your-dev-box
```

## Configuration

### Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `ZQ_PORT` | `4500` | Local HTTP/WebSocket port on `127.0.0.1` |
| `ZQ_DATA_DIR` | `~/.zenqueue` | Directory for `state.db`, task briefs, logs, token, and `settings.json` |
| `ZQ_TMUX_SOCKET` | `zenqueue` | Private tmux socket name (`tmux -L zenqueue`) |

### In-App Settings

Click the gear icon in the sidebar header to configure defaults (saved to `<ZQ_DATA_DIR>/settings.json`):
- **Default agent** (`claude` or `codex`)
- **Default directory** for new sessions and task repository browsing
- **Max concurrent tasks** (default `3`) — maximum active tasks across all projects
- **Max tasks per repo** (default `1`) — keep at `1` unless your agents isolate work in separate git worktrees
- **Use bundled workflow skills** (default `on`) — instructs Scope and task sessions to read and follow ZenQueue's bundled skills in `skills/`
- **Prevent system sleep** (default `Off`) — choose **Off**, **While tasks are working**, or **Whenever ZenQueue is running** to prevent idle system sleep automatically (`caffeinate -i -w <pid>` on macOS, `systemd-inhibit` on Linux) while letting the display dim

### Bundled Workflow Skills

ZenQueue ships five workflow skills in `skills/` (enabled by default and toggleable in Settings):
- **requirements-interviewer** (`skills/requirements-interviewer/SKILL.md`): used in Scope mode to run 1–2 short rounds of questions and lock down a tight v1 scope (5–12 requirements + explicit non-goals) before proposing tasks.
- **researcher** (`skills/researcher/SKILL.md`): used in Scope or research tasks to run evidence-backed research on any topic—requiring primary-source quotes or outputs with exact locations for every verified claim (`[V]`) and keeping inferences (`[I]`) separate.
- **architect** (`skills/architect/SKILL.md`): used for larger goals or architecture tasks to turn scoped requirements into components, options, decisions, and a build order.
- **design-review-council** (`skills/design-review-council/SKILL.md`): used to stress-test non-trivial architecture documents from multiple angles before coding.
- **test-pruner** (`skills/test-pruner/SKILL.md`): used during task coding to prune redundant or low-value tests with mutation checks before final review.

### Custom Agents

Claude Code and Codex ship built in (`server/agents.ts`). You can add or override agents in `<ZQ_DATA_DIR>/agents.json`.

### Optional: Hand-Started Agent Hooks & Start at Login

- **Agent hooks:** Run `npm run hooks -- install` to install reporting hooks into `~/.claude/settings.json` and `~/.codex/hooks.json` so agents you launch manually inside `+ Shell` sessions also report status and support resume. Originals are backed up to `<file>.before-zenqueue`, and hooks do nothing outside ZenQueue terminals. Remove anytime with `npm run hooks -- remove`.
- **Login service:** Run `bin/zq-service install` (`launchd` on macOS, `systemd --user` on Linux) to start ZenQueue automatically at login. Preview with `bin/zq-service print` or remove with `bin/zq-service remove`.

### Session CLI Helpers

Inside every ZenQueue terminal, two helper paths are exported in the environment:
- `$ZQ_REPORT` (`bin/zq-report`): reports session events (`done`, `blocked`, and hook status events) back to the local server, queuing reports to disk if the server is temporarily down.
- `$ZQ_TASK` (`bin/zq-task`): creates a new queued task in the current session's project and goal (used by scoping sessions, or runnable directly from a terminal).

## Architecture

```
                                               ┌┄┄┄┄┄┄┄ $ZQ_REPORT / $ZQ_TASK ┄┄┄┄┄┄┄┐
                                               ▼                                     ┆
browser (local or SSH tunnel) ──► [Web UI] ◄──► [Node Server] ──► [Dispatcher] ──► [tmux] ──► agent / shell
                                                   │                 │
                                                   ▼                 ▼
                                            [SQLite Store + brief files]   [Bundled Skills]
```

- **Web UI (`web/src/`):** React + TypeScript app serving the project/goal boards, task drawer, settings, Dark/Light themes, and `xterm.js` browser terminals over WebSocket.
- **Node Server (`server/main.ts`, `server/http.ts`):** Single local Node process bound to `127.0.0.1` serving static assets, REST APIs, and WebSocket terminal streams.
- **SQLite Store (`server/store.ts`):** Uses Node's built-in `node:sqlite` (`DatabaseSync`). On startup, `npm run server` creates `~/.zenqueue/state.db` automatically and runs all schema migrations—no separate database process or setup is needed. Long task briefs and feedback live as Markdown files under `~/.zenqueue/tasks/`.
- **Dispatcher (`server/dispatcher.ts`):** Plain TypeScript loop (no manager agent) that owns all task state transitions, concurrency/per-repo caps, prompt generation, and reboot restore.
- **Session Runtime (`server/sessions.ts`, `server/tmux.ts`, `server/terminal.ts`):** Manages a private `tmux` server (`tmux -L zenqueue`) in control mode so terminals outlive server restarts and restore after reboots.
- **Agent Settings & CLI (`server/agents.ts`, `bin/zq-report`, `bin/zq-task`, `skills/`):** Ships Claude Code and Codex definitions, bundled workflow skills, and CLI helpers for status reporting and task creation.

## Security & Storage

- Binds strictly to `127.0.0.1` with `Host` and `Origin` checks to block remote access and DNS rebinding.
- UI and terminal WebSocket routes require a locally generated bearer token (`<ZQ_DATA_DIR>/token`).
- Session report and task-creation routes authenticate with per-session secrets that are never exposed to the browser UI.
- All state lives locally in `<ZQ_DATA_DIR>/state.db` (`node:sqlite`) and Markdown brief files in `<ZQ_DATA_DIR>/tasks/`.

## Development & Tests

```bash
npm run typecheck
npm run build
npm test
```

## License

MIT — see [LICENSE](LICENSE).
