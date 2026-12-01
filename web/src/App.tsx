import { useEffect, useRef, useState, type FormEvent } from "react";
import type {
  Agent,
  AppSettings,
  Goal,
  PreventSleepMode,
  Project,
  Session,
  SessionStatus,
  Task,
} from "../../shared/types.ts";
import {
  cancelTask,
  continueTask,
  createProject,
  createSession,
  endSession,
  getSettings,
  hasToken,
  listAgents,
  listGoals,
  listProjects,
  listSessions,
  listTasks,
  markTaskDone,
  renameSession,
  saveSettings,
  sendBack,
} from "./api.ts";
import { Board } from "./Board.tsx";
import { ConfirmDialog, type ConfirmRequest } from "./ConfirmDialog.tsx";
import { FolderPicker } from "./FolderPicker.tsx";
import { GearIcon, MoonIcon, SunIcon } from "./Icons.tsx";
import { Terminal, type Theme } from "./Terminal.tsx";

const THEME_KEY = "zq-theme";

function loadTheme(): Theme {
  try {
    return localStorage.getItem(THEME_KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

const STATUS: Record<SessionStatus, string> = {
  starting: "Running",
  working: "Working",
  permission: "Waits for permission",
  idle: "Turn ended",
  done: "Done",
  blocked: "Blocked",
  exited: "Exited",
  failed: "Needs you",
};

function statusNote(session: Session): string {
  const since = session.statusAt
    ? `since ${new Date(session.statusAt).toLocaleTimeString()}`
    : "";
  const text =
    session.status === "exited"
      ? session.statusText && `exit code ${session.statusText}`
      : (session.statusText ?? "");
  return [text, since].filter(Boolean).join(" · ");
}

const openFromAddress = () =>
  Number(new URLSearchParams(location.search).get("s")) || null;

export function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [settings, setSettings] = useState<AppSettings>({
    defaultAgent: "claude",
    defaultFolder: "",
    maxConcurrentTasks: 3,
    maxTasksPerRepo: 1,
    useBundledSkills: true,
    preventSleep: "off",
  });
  const [showSettings, setShowSettings] = useState(false);
  const [theme, setTheme] = useState<Theme>(loadTheme);
  const [open, setOpen] = useState<number | null>(openFromAddress);
  const [sendBackOpen, setSendBackOpen] = useState(false);
  const [sendBackText, setSendBackText] = useState("");
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(
    null,
  );
  const [editingSession, setEditingSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const newProjectRef = useRef<HTMLDetailsElement>(null);

  const refresh = async () => {
    const [nextProjects, nextSessions, nextGoals, nextTasks] =
      await Promise.all([
        listProjects(),
        listSessions(),
        listGoals(),
        listTasks(),
      ]);
    setProjects(nextProjects);
    setSessions(nextSessions);
    setGoals(nextGoals);
    setTasks(nextTasks);
  };

  const run = (action: Promise<unknown>) =>
    action
      .then(refresh)
      .then(() => setError(null))
      .catch((e: Error) => setError(e.message));

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // ignore storage failures
    }
  }, [theme]);

  useEffect(() => {
    if (!hasToken()) return;
    run(
      Promise.all([listAgents(), getSettings()]).then(([a, s]) => {
        setAgents(a);
        setSettings(s);
      }),
    );
    const timer = window.setInterval(() => refresh().catch(() => {}), 2000);
    return () => window.clearInterval(timer);
  }, []);

  const show = (id: number | null) => {
    setShowSettings(false);
    setSendBackOpen(false);
    setSendBackText("");
    setOpen(id);
    history.replaceState(null, "", id ? `?s=${id}` : location.pathname);
  };

  if (!hasToken()) {
    return (
      <main className="notice">
        <div className="brand-title">
          <img src="/logo.png?v=2" alt="" className="brand-logo" />
          <h1>ZenQueue</h1>
        </div>
        <p>
          Open the link that the server printed when it started. It carries the
          access token.
        </p>
      </main>
    );
  }

  const submit = (event: FormEvent) => {
    event.preventDefault();
    run(
      createProject({ name }).then(() => {
        setName("");
        if (newProjectRef.current) newProjectRef.current.open = false;
      }),
    );
  };

  const openSession = sessions.find((session) => session.id === open);
  const sessionTask = openSession
    ? tasks.find(
        (t) =>
          t.sessionId === openSession.id &&
          t.state !== "done" &&
          t.state !== "canceled",
      )
    : undefined;
  const archivedProjectIds = new Set(
    projects.filter((p) => p.archived).map((p) => p.id),
  );
  const activeProjects = projects.filter((p) => !p.archived);
  const waiting = tasks.filter(
    (task) =>
      !task.archived &&
      !archivedProjectIds.has(task.projectId) &&
      (task.state === "needs-you" || task.state === "review"),
  ).length;
  document.title = `${waiting ? `(${waiting}) ` : ""}ZenQueue`;

  return (
    <div className="layout">
      <aside>
        <div className="brand">
          <div className="brand-title">
            <img src="/logo.png?v=2" alt="" className="brand-logo" />
            <h1>ZenQueue</h1>
          </div>
          <button
            type="button"
            className={`quiet icon${showSettings ? " active" : ""}`}
            title="Settings"
            aria-label="Settings"
            onClick={() => setShowSettings((v) => !v)}
          >
            <GearIcon size={16} />
          </button>
        </div>
        <button
          type="button"
          className={!showSettings && open === null ? "nav-tab active" : "nav-tab"}
          onClick={() => show(null)}
        >
          <span>Tasks</span>
          {waiting > 0 && <span className="badge">{waiting}</span>}
        </button>

        {error && <p className="error sidebar-error">{error}</p>}

        <div className="sidebar-projects">
          <div
            className={
              !showSettings && openSession
                ? "sidebar-heading active"
                : "sidebar-heading"
            }
          >
            Projects
          </div>
          {activeProjects.length === 0 && (
            <p className="muted sidebar-empty">No projects yet.</p>
          )}

          {activeProjects.map((project) => {
            const mine = sessions.filter(
              (session) => session.projectId === project.id,
            );
            return (
              <section key={project.id}>
                <header>
                  <strong className="project-name">{project.name}</strong>
                  <div className="project-actions">
                    <button
                      type="button"
                      className="quiet"
                      title="Open a plain shell in this project"
                      onClick={() =>
                        run(
                          createSession(project.id, {}).then((session) =>
                            show(session.id),
                          ),
                        )
                      }
                    >
                      + Shell
                    </button>
                  </div>
                </header>
                {mine.length > 0 && (
                  <ul>
                    {mine.map((session) => (
                      <li
                        key={session.id}
                        className={
                          !showSettings && session.id === open ? "open" : ""
                        }
                        onClick={() => show(session.id)}
                      >
                        <span className="session-title">
                          <span className="session-name">{session.name}</span>
                          {session.activeAgent && (
                            <AgentLogo agent={session.activeAgent} />
                          )}
                        </span>
                        {session.status && (
                          <span
                            className={`status ${session.status}`}
                            title={statusNote(session)}
                          >
                            {STATUS[session.status]}
                          </span>
                        )}
                        <button
                          type="button"
                          className="quiet icon"
                          title="Session settings"
                          aria-label="Session settings"
                          onClick={(event) => {
                            event.stopPropagation();
                            setEditingSession(session);
                          }}
                        >
                          <GearIcon size={13} />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
        </div>

        <details
          ref={newProjectRef}
          className="sidebar-footer"
          open={activeProjects.length === 0}
        >
          <summary>+ New project</summary>
          <form onSubmit={submit}>
            <label>
              Name
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </label>
            <button type="submit">Create project</button>
          </form>
        </details>

        <div className="sidebar-theme" role="group" aria-label="Color scheme">
          <button
            type="button"
            className={theme === "dark" ? "theme-btn active" : "theme-btn"}
            aria-pressed={theme === "dark"}
            onClick={() => setTheme("dark")}
          >
            <MoonIcon size={13} />
            <span>Dark Mode</span>
          </button>
          <button
            type="button"
            className={theme === "light" ? "theme-btn active" : "theme-btn"}
            aria-pressed={theme === "light"}
            onClick={() => setTheme("light")}
          >
            <SunIcon size={13} />
            <span>Light Mode</span>
          </button>
        </div>
      </aside>

      <main>
        {showSettings ? (
          <SettingsPanel
            settings={settings}
            agents={agents}
            onSave={(next) =>
              run(
                saveSettings(next).then((saved) => {
                  setSettings(saved);
                  setShowSettings(false);
                }),
              )
            }
            onClose={() => setShowSettings(false)}
          />
        ) : openSession ? (
          <>
            <div className="bar">
              <span className="bar-title">
                <strong>{openSession.name}</strong>
                {openSession.activeAgent && (
                  <AgentLogo agent={openSession.activeAgent} />
                )}
              </span>
              {openSession.status && (
                <span className={`status ${openSession.status}`}>
                  {STATUS[openSession.status]}
                </span>
              )}
              {openSession.status && (
                <span className="muted">{statusNote(openSession)}</span>
              )}
              <code>{openSession.folder}</code>
              {sessionTask && (
                <div className="bar-actions">
                  {sessionTask.prUrl && (
                    <a
                      href={sessionTask.prUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Open PR
                    </a>
                  )}
                  {sessionTask.state === "review" && (
                    <>
                      <button
                        type="button"
                        className="primary"
                        onClick={() =>
                          run(markTaskDone(sessionTask.id)).then(() =>
                            show(null),
                          )
                        }
                      >
                        Mark Done
                      </button>
                      <button
                        type="button"
                        onClick={() => setSendBackOpen((v) => !v)}
                      >
                        Send back
                      </button>
                    </>
                  )}
                  {sessionTask.state === "needs-you" && (
                    <>
                      <button
                        type="button"
                        className="primary"
                        onClick={() => run(continueTask(sessionTask.id))}
                      >
                        Continue
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          run(markTaskDone(sessionTask.id)).then(() =>
                            show(null),
                          )
                        }
                      >
                        Mark Done
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="quiet danger"
                    onClick={() =>
                      setConfirmRequest({
                        title: `Cancel "${sessionTask.title}"?`,
                        message:
                          "Are you sure you want to cancel this task and end its session?",
                        confirmLabel: "Cancel task",
                        onConfirm: () =>
                          run(cancelTask(sessionTask.id)).then(() =>
                            show(null),
                          ),
                      })
                    }
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
            {sessionTask?.state === "review" && sendBackOpen && (
              <form
                className="sendback-bar"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!sendBackText.trim()) return;
                  run(
                    sendBack(sessionTask.id, sendBackText).then(() => {
                      setSendBackText("");
                      setSendBackOpen(false);
                    }),
                  );
                }}
              >
                <input
                  value={sendBackText}
                  onChange={(e) => setSendBackText(e.target.value)}
                  placeholder="Specify changes needed..."
                  autoFocus
                />
                <button type="submit" disabled={!sendBackText.trim()}>
                  Send
                </button>
                <button
                  type="button"
                  className="quiet"
                  onClick={() => setSendBackOpen(false)}
                >
                  ×
                </button>
              </form>
            )}
            <Terminal
              key={openSession.id}
              sessionId={openSession.id}
              theme={theme}
            />
          </>
        ) : (
          <Board
            projects={projects}
            goals={goals}
            tasks={tasks}
            sessions={sessions}
            agents={agents}
            settings={settings}
            run={run}
            openSession={show}
            askConfirm={setConfirmRequest}
          />
        )}
      </main>
      <SessionSettingsModal
        session={editingSession}
        onSave={(id, nextName) =>
          run(renameSession(id, nextName)).then(() => setEditingSession(null))
        }
        onDelete={(session) => {
          setEditingSession(null);
          setConfirmRequest({
            title: `Delete "${session.name}"?`,
            message:
              "Are you sure you want to end and delete this terminal session?",
            confirmLabel: "Delete",
            onConfirm: () =>
              run(endSession(session.id)).then(() => {
                if (open === session.id) show(null);
              }),
          });
        }}
        onClose={() => setEditingSession(null)}
      />
      <ConfirmDialog
        request={confirmRequest}
        onClose={() => setConfirmRequest(null)}
      />
    </div>
  );
}

function AgentLogo({ agent }: { agent: string }) {
  if (agent === "claude") {
    return (
      <svg
        className="agent-logo claude"
        viewBox="0 0 24 24"
        width="14"
        height="14"
        fill="currentColor"
        aria-label="Claude Code"
      >
        <title>Claude Code</title>
        <path d="M12 2l1.6 6.4L19 4.5l-3.9 5.9L21.5 12l-6.4 1.6L19 19.5l-5.4-3.9L12 22l-1.6-6.4L5 19.5l3.9-5.9L2.5 12l6.4-1.6L5 4.5l5.4 3.9z" />
      </svg>
    );
  }
  if (agent === "codex") {
    return (
      <svg
        className="agent-logo codex"
        viewBox="0 0 24 24"
        width="14"
        height="14"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-label="Codex"
      >
        <title>Codex</title>
        <path d="M12 3a4.5 4.5 0 0 1 3.9 2.25A4.5 4.5 0 0 1 19.8 12a4.5 4.5 0 0 1-3.9 6.75A4.5 4.5 0 0 1 8.1 18.75 4.5 4.5 0 0 1 4.2 12a4.5 4.5 0 0 1 3.9-6.75A4.5 4.5 0 0 1 12 3z" />
        <polygon points="12 8.2 15.3 10.1 15.3 13.9 12 15.8 8.7 13.9 8.7 10.1" />
      </svg>
    );
  }
  return null;
}

function SessionSettingsModal({
  session,
  onSave,
  onDelete,
  onClose,
}: {
  session: Session | null;
  onSave: (id: number, name: string) => void;
  onDelete: (session: Session) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(session?.name ?? "");

  useEffect(() => {
    setName(session?.name ?? "");
  }, [session?.id, session?.name]);

  useEffect(() => {
    if (!session) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [session, onClose]);

  if (!session) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form
        className="modal-card"
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) onSave(session.id, name.trim());
        }}
      >
        <div className="modal-header">
          <h3>Session settings</h3>
          <button type="button" className="quiet" onClick={onClose}>
            ×
          </button>
        </div>
        <label>
          Name
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            autoFocus
          />
        </label>
        <div className="modal-actions split">
          <button
            type="button"
            className="danger"
            onClick={() => onDelete(session)}
          >
            Delete
          </button>
          <div className="row">
            <button type="button" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" disabled={!name.trim()}>
              Save
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

function SettingsPanel({
  settings,
  agents,
  onSave,
  onClose,
}: {
  settings: AppSettings;
  agents: Agent[];
  onSave: (next: AppSettings) => Promise<void>;
  onClose: () => void;
}) {
  const [defaultAgent, setDefaultAgent] = useState(settings.defaultAgent);
  const [defaultFolder, setDefaultFolder] = useState(settings.defaultFolder);
  const [maxConcurrentTasks, setMaxConcurrentTasks] = useState(
    settings.maxConcurrentTasks,
  );
  const [maxTasksPerRepo, setMaxTasksPerRepo] = useState(
    settings.maxTasksPerRepo,
  );
  const [useBundledSkills, setUseBundledSkills] = useState(
    settings.useBundledSkills,
  );
  const [preventSleep, setPreventSleep] = useState<PreventSleepMode>(
    settings.preventSleep,
  );

  useEffect(() => {
    setDefaultAgent(settings.defaultAgent);
    setDefaultFolder(settings.defaultFolder);
    setMaxConcurrentTasks(settings.maxConcurrentTasks);
    setMaxTasksPerRepo(settings.maxTasksPerRepo);
    setUseBundledSkills(settings.useBundledSkills);
    setPreventSleep(settings.preventSleep);
  }, [
    settings.defaultAgent,
    settings.defaultFolder,
    settings.maxConcurrentTasks,
    settings.maxTasksPerRepo,
    settings.useBundledSkills,
    settings.preventSleep,
  ]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSave({
      defaultAgent,
      defaultFolder: defaultFolder.trim(),
      maxConcurrentTasks: Math.max(1, Math.floor(maxConcurrentTasks) || 1),
      maxTasksPerRepo: Math.max(1, Math.floor(maxTasksPerRepo) || 1),
      useBundledSkills,
      preventSleep,
    });
  };

  return (
    <div className="settings-page">
      <form className="settings-card" onSubmit={submit}>
        <header>
          <h2>Settings</h2>
          <button type="button" className="quiet" onClick={onClose}>
            ×
          </button>
        </header>
        <p className="muted">
          Defaults for new sessions, scoping sessions, and automatic queue
          execution.
        </p>
        <label>
          Default agent
          <select
            value={defaultAgent}
            onChange={(e) => setDefaultAgent(e.target.value)}
          >
            {agents.map((a) => (
              <option key={a.key} value={a.key}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        <div className="field">
          <span className="field-label">Default directory</span>
          <FolderPicker
            value={defaultFolder}
            onChange={setDefaultFolder}
            startDir={defaultFolder}
            placeholder="/Users/ethan/Projects"
            required
          />
        </div>
        <div className="row">
          <label>
            Max concurrent tasks
            <input
              type="number"
              min={1}
              value={maxConcurrentTasks}
              onChange={(e) => setMaxConcurrentTasks(Number(e.target.value))}
              required
            />
          </label>
          <label>
            Max tasks per repo
            <input
              type="number"
              min={1}
              value={maxTasksPerRepo}
              onChange={(e) => setMaxTasksPerRepo(Number(e.target.value))}
              required
            />
          </label>
        </div>
        <p className="muted settings-hint">
          Keep Max tasks per repo at 1 unless your agents isolate work in
          separate worktrees.
        </p>
        <label className="check">
          <input
            type="checkbox"
            checked={useBundledSkills}
            onChange={(e) => setUseBundledSkills(e.target.checked)}
          />
          Use bundled workflow skills
        </label>
        <p className="muted settings-hint">
          Instructs Scope and task sessions to load ZenQueue&apos;s bundled
          skills (requirements-interviewer, researcher, architect,
          design-review-council, and test-pruner).
        </p>
        <label>
          Prevent system sleep
          <select
            value={preventSleep}
            onChange={(e) =>
              setPreventSleep(e.target.value as PreventSleepMode)
            }
          >
            <option value="off">Off</option>
            <option value="working">While tasks are working</option>
            <option value="always">Whenever ZenQueue is running</option>
          </select>
        </label>
        <p className="muted settings-hint">
          Uses caffeinate -i on macOS and systemd-inhibit on Linux to prevent
          idle system sleep while letting the display dim.
        </p>
        <div className="row">
          <button type="submit">Save</button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}
