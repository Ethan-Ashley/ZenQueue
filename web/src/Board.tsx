import { useEffect, useState, type FormEvent } from "react";
import type {
  Agent,
  AppSettings,
  Goal,
  Project,
  Session,
  Task,
  TaskDetail,
  TaskInput,
  TaskState,
} from "../../shared/types.ts";
import {
  archiveGoal,
  archiveProject,
  archiveTask,
  cancelTask,
  continueTask,
  createGoal,
  createTask,
  deleteGoal,
  deleteProject,
  deleteTask,
  getTask,
  markTaskDone,
  orderGoalQueue,
  orderQueue,
  renameProject,
  sendBack,
  setGoalRunning,
  setProjectRunning,
  startScoping,
  startTaskNow,
  updateGoal,
  updateTask,
} from "./api.ts";
import type { ConfirmRequest } from "./ConfirmDialog.tsx";
import { FolderPicker } from "./FolderPicker.tsx";
import { GearIcon } from "./Icons.tsx";

const capitalize = (text: string | null | undefined) =>
  text ? text[0].toUpperCase() + text.slice(1) : "";

const STATE: Record<TaskState, string> = {
  queued: "Queued",
  working: "Working",
  "needs-you": "Needs you",
  review: "Review",
  done: "Done",
  canceled: "Canceled",
};

type Drawer =
  | { kind: "project"; project: Project }
  | { kind: "task"; task: Task }
  | { kind: "new-task"; projectId: number; goalId: number | null }
  | { kind: "goal"; projectId: number; goal?: Goal }
  | { kind: "scope"; projectId: number; goal: Goal | null };

interface Props {
  projects: Project[];
  goals: Goal[];
  tasks: Task[];
  sessions: Session[];
  agents: Agent[];
  settings: AppSettings;
  run: (action: Promise<unknown>) => Promise<void>;
  openSession: (id: number) => void;
  askConfirm: (req: ConfirmRequest) => void;
}

export function Board({
  projects,
  goals,
  tasks,
  sessions,
  agents,
  settings,
  run,
  openSession,
  askConfirm,
}: Props) {
  const [drawer, setDrawer] = useState<Drawer | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  const shift = (
    queue: Task[],
    index: number,
    by: number,
    goalId: number | null,
  ) => {
    const ids = queue.map((t) => t.id);
    [ids[index], ids[index + by]] = [ids[index + by], ids[index]];
    run(
      goalId !== null
        ? orderGoalQueue(goalId, ids)
        : orderQueue(queue[0].projectId, ids),
    );
  };

  const openTaskId = drawer?.kind === "task" ? drawer.task.id : null;

  const recentRepos = (projectId: number) => [
    ...new Set(
      tasks
        .filter((t) => t.projectId === projectId && t.repo)
        .map((t) => t.repo!),
    ),
  ];

  const card = (
    task: Task,
    queue: Task[],
    goalId: number | null,
  ) => {
    const index = queue.indexOf(task);
    const hasLiveSession =
      task.sessionId !== null && sessions.some((s) => s.id === task.sessionId);
    const note =
      task.state === "queued" ||
      task.state === "done" ||
      task.state === "canceled"
        ? ""
        : capitalize(task.stateReason);
    return (
      <div
        key={task.id}
        className={`task-card ${task.state}${task.id === openTaskId ? " open" : ""}`}
        onClick={() => setDrawer({ kind: "task", task })}
      >
        <div className="card-top">
          {index >= 0 && <span className="muted card-num">{index + 1}.</span>}
          <span className="card-title">{task.title}</span>
          {index >= 0 && queue.length > 1 && (
            <span className="card-order" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                className="quiet"
                title="Move earlier in queue"
                disabled={index === 0}
                onClick={() => shift(queue, index, -1, goalId)}
              >
                ↑
              </button>
              <button
                type="button"
                className="quiet"
                title="Move later in queue"
                disabled={index === queue.length - 1}
                onClick={() => shift(queue, index, 1, goalId)}
              >
                ↓
              </button>
            </span>
          )}
        </div>
        {(task.state === "needs-you" ||
          task.state === "canceled" ||
          note ||
          task.prUrl) && (
          <div className="card-meta">
            {task.state === "needs-you" && (
              <span className="needs">
                Needs you{note ? " ·" : ""}
              </span>
            )}
            {task.state === "canceled" && (
              <span className="muted">Canceled</span>
            )}
            {task.prUrl && (
              <a
                href={task.prUrl}
                target="_blank"
                rel="noreferrer"
                onClick={(e) => e.stopPropagation()}
              >
                PR
              </a>
            )}
            {note && <span className="muted card-note">{note}</span>}
          </div>
        )}
        <div className="card-foot">
          <span className="kind">{task.agent}</span>
          <span className="grow" />
          {hasLiveSession && (
            <button
              type="button"
              className="quiet accent"
              title="Open this task's terminal session"
              onClick={(e) => {
                e.stopPropagation();
                openSession(task.sessionId!);
              }}
            >
              Go to session
            </button>
          )}
          {task.state === "queued" && (
            <button
              type="button"
              className="quiet accent"
              title="Start this task now"
              onClick={(e) => {
                e.stopPropagation();
                run(startTaskNow(task.id));
              }}
            >
              Start
            </button>
          )}
          {task.state === "done" && (
            <button
              type="button"
              className="quiet"
              title="Archive this task"
              onClick={(e) => {
                e.stopPropagation();
                run(archiveTask(task.id, true));
              }}
            >
              Archive
            </button>
          )}
          {task.state === "canceled" && (
            <button
              type="button"
              className="quiet danger"
              title="Delete this task"
              onClick={(e) => {
                e.stopPropagation();
                askConfirm({
                  title: `Delete "${task.title}"?`,
                  message:
                    "Are you sure you want to permanently delete this task? This cannot be undone.",
                  onConfirm: () => run(deleteTask(task.id)),
                });
              }}
            >
              Delete
            </button>
          )}
          <button
            type="button"
            className="quiet icon"
            title="Task settings"
            aria-label="Task settings"
            onClick={(e) => {
              e.stopPropagation();
              setDrawer({ kind: "task", task });
            }}
          >
            <GearIcon size={13} />
          </button>
        </div>
      </div>
    );
  };

  const renderLane = (laneTasks: Task[], goalId: number | null) => {
    const queued = laneTasks.filter((t) => t.state === "queued");
    const working = [
      ...laneTasks.filter((t) => t.state === "needs-you"),
      ...laneTasks.filter((t) => t.state === "working"),
    ];
    const review = laneTasks.filter((t) => t.state === "review");
    const done = [
      ...laneTasks.filter((t) => t.state === "done"),
      ...laneTasks.filter((t) => t.state === "canceled"),
    ];
    const columns = [
      { key: "queued", label: "Queued", items: queued },
      { key: "working", label: "Working", items: working },
      { key: "review", label: "Review", items: review },
      { key: "done", label: "Done", items: done },
    ];
    return (
      <div className="kanban">
        {columns.map((col) => (
          <div key={col.key} className={`kanban-col ${col.key}`}>
            <div className="kanban-head">
              <span>{col.label}</span>
              <span className="muted">{col.items.length}</span>
            </div>
            <div className="kanban-body">
              {col.items.map((t) => card(t, queued, goalId))}
            </div>
          </div>
        ))}
      </div>
    );
  };

  const activeProjects = projects.filter((p) => !p.archived);
  const archivedProjects = projects.filter((p) => p.archived);
  const archivedGoals = goals.filter((g) => g.archived);
  const archivedTasks = tasks.filter((t) => t.archived);
  const archivedCount =
    archivedProjects.length + archivedGoals.length + archivedTasks.length;

  const projectName = (projectId: number) =>
    projects.find((p) => p.id === projectId)?.name ?? "";
  const goalName = (goalId: number | null) =>
    goalId !== null ? (goals.find((g) => g.id === goalId)?.title ?? "") : "";

  return (
    <div className="board">
      <div className="projects">
        {archivedCount > 0 && (
          <div className="board-toolbar">
            <button
              type="button"
              className={showArchived ? "primary" : ""}
              onClick={() => setShowArchived((v) => !v)}
            >
              {showArchived
                ? `Hide Archived (${archivedCount})`
                : `Show Archived (${archivedCount})`}
            </button>
          </div>
        )}
        {activeProjects.length === 0 && !showArchived && (
          <p className="muted">Create a project in the sidebar to begin.</p>
        )}
        {activeProjects.map((project) => {
          const mine = tasks.filter(
            (t) => t.projectId === project.id && !t.archived,
          );
          const projectGoals = goals.filter(
            (g) => g.projectId === project.id && !g.archived,
          );
          const visibleGoalIds = new Set(projectGoals.map((g) => g.id));
          const loose = mine.filter(
            (t) => t.goalId === null || !visibleGoalIds.has(t.goalId),
          );
          const looseQueued = loose.filter((t) => t.state === "queued");

          return (
            <section key={project.id}>
              <header>
                <h2>{project.name}</h2>
                <button
                  type="button"
                  className="quiet"
                  onClick={() =>
                    setDrawer({
                      kind: "scope",
                      projectId: project.id,
                      goal: null,
                    })
                  }
                >
                  Scope
                </button>
                <button
                  type="button"
                  className="quiet"
                  onClick={() =>
                    setDrawer({ kind: "goal", projectId: project.id })
                  }
                >
                  + Goal
                </button>
                <button
                  type="button"
                  className="quiet"
                  onClick={() =>
                    setDrawer({
                      kind: "new-task",
                      projectId: project.id,
                      goalId: null,
                    })
                  }
                >
                  + Task
                </button>
                <button
                  type="button"
                  className="quiet icon"
                  title="Project settings"
                  aria-label="Project settings"
                  onClick={() => setDrawer({ kind: "project", project })}
                >
                  <GearIcon size={13} />
                </button>
              </header>

              {projectGoals.map((goal) => {
                const of = mine.filter((t) => t.goalId === goal.id);
                const goalQueued = of.filter((t) => t.state === "queued");
                return (
                  <div key={goal.id} className="group">
                    <header className="goal">
                      <strong>{goal.title}</strong>
                      <span className="muted">
                        {of.filter((t) => t.state === "done").length} of{" "}
                        {of.length} done
                      </span>
                      {goal.running && <span className="muted">· Running</span>}
                      <span className="muted grow">{goal.description}</span>
                      {(goalQueued.length > 0 || goal.running) && (
                        <button
                          type="button"
                          className={goal.running ? "quiet" : "quiet accent"}
                          onClick={() =>
                            run(setGoalRunning(goal.id, !goal.running))
                          }
                        >
                          {goal.running ? "Pause" : "Kick off"}
                        </button>
                      )}
                      <button
                        type="button"
                        className="quiet"
                        title="Open a session to scope tasks for this goal"
                        onClick={() =>
                          setDrawer({
                            kind: "scope",
                            projectId: project.id,
                            goal,
                          })
                        }
                      >
                        Scope
                      </button>
                      <button
                        type="button"
                        className="quiet"
                        title="Add a task to this goal"
                        onClick={() =>
                          setDrawer({
                            kind: "new-task",
                            projectId: project.id,
                            goalId: goal.id,
                          })
                        }
                      >
                        + Task
                      </button>
                      <button
                        type="button"
                        className="quiet icon"
                        title="Goal settings"
                        aria-label="Goal settings"
                        onClick={() =>
                          setDrawer({
                            kind: "goal",
                            projectId: project.id,
                            goal,
                          })
                        }
                      >
                        <GearIcon size={13} />
                      </button>
                    </header>
                    {renderLane(of, goal.id)}
                  </div>
                );
              })}

              {loose.length > 0 && (
                <div className="group">
                  <header className="goal">
                    <strong className="muted">One-off</strong>
                    <span className="muted grow">
                      {loose.filter((t) => t.state === "done").length} of{" "}
                      {loose.length} done
                    </span>
                    {(looseQueued.length > 0 || project.running) && (
                      <button
                        type="button"
                        className={project.running ? "quiet" : "quiet accent"}
                        onClick={() =>
                          run(setProjectRunning(project.id, !project.running))
                        }
                      >
                        {project.running ? "Pause" : "Kick off"}
                      </button>
                    )}
                    <button
                      type="button"
                      className="quiet"
                      onClick={() =>
                        setDrawer({
                          kind: "new-task",
                          projectId: project.id,
                          goalId: null,
                        })
                      }
                    >
                      + Task
                    </button>
                  </header>
                  {renderLane(loose, null)}
                </div>
              )}

              {mine.length === 0 && projectGoals.length === 0 && (
                <p className="muted">
                  No goals or tasks yet. Add a goal, add a task, or click Scope.
                </p>
              )}
            </section>
          );
        })}

        {showArchived && archivedCount > 0 && (
          <div className="archived-section">
            <h2>Archived</h2>
            {archivedProjects.length > 0 && (
              <div className="group">
                <h3>Projects</h3>
                <ul>
                  {archivedProjects.map((project) => (
                    <li key={project.id}>
                      <span className="title grow">{project.name}</span>
                      <button
                        type="button"
                        className="quiet"
                        onClick={() => run(archiveProject(project.id, false))}
                      >
                        Unarchive
                      </button>
                      <button
                        type="button"
                        className="quiet danger"
                        onClick={() =>
                          askConfirm({
                            title: `Delete "${project.name}"?`,
                            message:
                              "Are you sure you want to permanently delete this project and all of its goals and tasks?",
                            onConfirm: () => run(deleteProject(project.id)),
                          })
                        }
                      >
                        Delete
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {archivedGoals.length > 0 && (
              <div className="group">
                <h3>Goals</h3>
                <ul>
                  {archivedGoals.map((goal) => (
                    <li key={goal.id}>
                      <span className="title">{goal.title}</span>
                      <span className="muted grow">
                        {projectName(goal.projectId)}
                      </span>
                      <button
                        type="button"
                        className="quiet"
                        onClick={() => run(archiveGoal(goal.id, false))}
                      >
                        Unarchive
                      </button>
                      <button
                        type="button"
                        className="quiet danger"
                        onClick={() =>
                          askConfirm({
                            title: `Delete "${goal.title}"?`,
                            message:
                              "Are you sure you want to permanently delete this goal? Its tasks will stay.",
                            onConfirm: () => run(deleteGoal(goal.id)),
                          })
                        }
                      >
                        Delete
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {archivedTasks.length > 0 && (
              <div className="group">
                <h3>Tasks</h3>
                <ul>
                  {archivedTasks.map((task) => {
                    const umbrella = [
                      projectName(task.projectId),
                      goalName(task.goalId),
                    ]
                      .filter(Boolean)
                      .join(" / ");
                    return (
                      <li
                        key={task.id}
                        onClick={() => setDrawer({ kind: "task", task })}
                      >
                        <span className={`state ${task.state}`}>
                          {STATE[task.state]}
                        </span>
                        <span className="title">{task.title}</span>
                        <span className="muted grow">{umbrella}</span>
                        {task.prUrl && (
                          <a
                            href={task.prUrl}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                          >
                            PR
                          </a>
                        )}
                        <button
                          type="button"
                          className="quiet"
                          onClick={(e) => {
                            e.stopPropagation();
                            run(archiveTask(task.id, false));
                          }}
                        >
                          Unarchive
                        </button>
                        <button
                          type="button"
                          className="quiet danger"
                          onClick={(e) => {
                            e.stopPropagation();
                            askConfirm({
                              title: `Delete "${task.title}"?`,
                              message:
                                "Are you sure you want to permanently delete this task?",
                              onConfirm: () => run(deleteTask(task.id)),
                            });
                          }}
                        >
                          Delete
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>

      {drawer?.kind === "project" && (
        <ProjectForm
          key={`project-${drawer.project.id}`}
          project={
            projects.find((p) => p.id === drawer.project.id) ?? drawer.project
          }
          run={run}
          askConfirm={askConfirm}
          close={() => setDrawer(null)}
        />
      )}

      {drawer?.kind === "goal" && (
        <GoalForm
          key={drawer.goal ? `goal-${drawer.goal.id}` : `new-goal-${drawer.projectId}`}
          projectId={drawer.projectId}
          goal={
            drawer.goal
              ? (goals.find((g) => g.id === drawer.goal!.id) ?? drawer.goal)
              : undefined
          }
          run={run}
          askConfirm={askConfirm}
          close={() => setDrawer(null)}
        />
      )}

      {drawer?.kind === "scope" && (
        <ScopeForm
          key={`scope-${drawer.projectId}-${drawer.goal?.id ?? 0}`}
          projectId={drawer.projectId}
          goal={drawer.goal}
          agents={agents}
          settings={settings}
          repos={recentRepos(drawer.projectId)}
          run={run}
          openSession={openSession}
          close={() => setDrawer(null)}
        />
      )}

      {(drawer?.kind === "task" || drawer?.kind === "new-task") && (
        <TaskForm
          key={
            drawer.kind === "task"
              ? `task-${drawer.task.id}`
              : `new-${drawer.projectId}-${drawer.goalId ?? 0}`
          }
          task={
            drawer.kind === "task"
              ? (tasks.find((t) => t.id === drawer.task.id) ?? drawer.task)
              : null
          }
          projectId={
            drawer.kind === "task" ? drawer.task.projectId : drawer.projectId
          }
          initialGoalId={
            drawer.kind === "task" ? drawer.task.goalId : drawer.goalId
          }
          goals={goals}
          agents={agents}
          settings={settings}
          repos={recentRepos(
            drawer.kind === "task" ? drawer.task.projectId : drawer.projectId,
          )}
          run={run}
          openSession={openSession}
          askConfirm={askConfirm}
          close={() => setDrawer(null)}
        />
      )}
    </div>
  );
}

function ProjectForm({
  project,
  run,
  askConfirm,
  close,
}: {
  project: Project;
  run: Props["run"];
  askConfirm: Props["askConfirm"];
  close: () => void;
}) {
  const [name, setName] = useState(project.name);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    run(renameProject(project.id, name).then(close));
  };

  return (
    <form className="task" onSubmit={submit}>
      <header>
        <strong>Project settings</strong>
        <button type="button" className="quiet" onClick={close}>
          ×
        </button>
      </header>
      <label>
        Name
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          autoFocus
        />
      </label>
      <div className="row">
        <button type="submit">Save</button>
      </div>
      <div className="row task-footer">
        <button
          type="button"
          onClick={() =>
            run(archiveProject(project.id, !project.archived)).then(close)
          }
        >
          {project.archived ? "Unarchive" : "Archive"}
        </button>
        <button
          type="button"
          className="danger"
          onClick={() =>
            askConfirm({
              title: `Delete "${project.name}"?`,
              message:
                "Are you sure you want to permanently delete this project and all of its goals, tasks, and sessions?",
              onConfirm: () => run(deleteProject(project.id)).then(close),
            })
          }
        >
          Delete
        </button>
      </div>
    </form>
  );
}

function GoalForm({
  projectId,
  goal,
  run,
  askConfirm,
  close,
}: {
  projectId: number;
  goal?: Goal;
  run: Props["run"];
  askConfirm: Props["askConfirm"];
  close: () => void;
}) {
  const [title, setTitle] = useState(goal?.title ?? "");
  const [description, setDescription] = useState(goal?.description ?? "");

  const submit = (event: FormEvent) => {
    event.preventDefault();
    run(
      (goal
        ? updateGoal(goal.id, { title, description })
        : createGoal(projectId, { title, description })
      ).then(close),
    );
  };

  return (
    <form className="task" onSubmit={submit}>
      <header>
        <strong>{goal ? "Goal settings" : "New goal"}</strong>
        <button type="button" className="quiet" onClick={close}>
          ×
        </button>
      </header>
      <label>
        Title
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Improve mobile UI"
          required
          autoFocus
        />
      </label>
      <label>
        Description
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={5}
          placeholder="What success looks like for this goal"
        />
      </label>
      <div className="row">
        <button type="submit">{goal ? "Save" : "Create goal"}</button>
      </div>
      {goal && (
        <div className="row task-footer">
          <button
            type="button"
            onClick={() =>
              run(archiveGoal(goal.id, !goal.archived)).then(close)
            }
          >
            {goal.archived ? "Unarchive" : "Archive"}
          </button>
          <button
            type="button"
            className="danger"
            onClick={() =>
              askConfirm({
                title: `Delete "${goal.title}"?`,
                message:
                  "Are you sure you want to delete this goal? Its tasks will stay in the project.",
                onConfirm: () => run(deleteGoal(goal.id)).then(close),
              })
            }
          >
            Delete
          </button>
        </div>
      )}
    </form>
  );
}

function ScopeForm({
  projectId,
  goal,
  agents,
  settings,
  repos,
  run,
  openSession,
  close,
}: {
  projectId: number;
  goal: Goal | null;
  agents: Agent[];
  settings: AppSettings;
  repos: string[];
  run: Props["run"];
  openSession: Props["openSession"];
  close: () => void;
}) {
  const [agent, setAgent] = useState(
    settings.defaultAgent || agents[0]?.key || "claude",
  );
  const [folder, setFolder] = useState(repos[0] ?? settings.defaultFolder);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    run(
      startScoping(projectId, {
        goalId: goal?.id ?? null,
        folder: folder.trim() || undefined,
        agent,
      }).then((session) => {
        close();
        openSession(session.id);
      }),
    );
  };

  return (
    <form className="task" onSubmit={submit}>
      <header>
        <strong>{goal ? `Scope: ${goal.title}` : "Scope tasks"}</strong>
        <button type="button" className="quiet" onClick={close}>
          ×
        </button>
      </header>
      <p className="muted">
        Opens an interactive session. Discuss what you want, and at the end the
        agent adds tasks straight to the queue.
      </p>
      <label>
        Agent
        <select value={agent} onChange={(e) => setAgent(e.target.value)}>
          {agents.map((a) => (
            <option key={a.key} value={a.key}>
              {a.name}
            </option>
          ))}
        </select>
      </label>
      <div className="field">
        <span className="field-label">Repo folder (optional)</span>
        <FolderPicker
          value={folder}
          onChange={setFolder}
          startDir={settings.defaultFolder}
          placeholder={settings.defaultFolder || "/path/to/repo"}
        />
      </div>
      <div className="row">
        <button type="submit">Open scoping session</button>
      </div>
    </form>
  );
}

function TaskForm({
  task,
  projectId,
  initialGoalId,
  goals,
  agents,
  settings,
  repos,
  run,
  openSession,
  askConfirm,
  close,
}: {
  task: Task | null;
  projectId: number;
  initialGoalId: number | null;
  goals: Goal[];
  agents: Agent[];
  settings: AppSettings;
  repos: string[];
  run: Props["run"];
  openSession: Props["openSession"];
  askConfirm: Props["askConfirm"];
  close: () => void;
}) {
  const [input, setInput] = useState<TaskInput>({
    title: task?.title ?? "",
    description: task?.description ?? "",
    exitCriteria: task?.exitCriteria ?? "",
    goalId: task ? task.goalId : initialGoalId,
    repo: task?.repo ?? repos[0] ?? null,
    agent: task?.agent ?? settings.defaultAgent ?? agents[0]?.key ?? "claude",
  });
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [back, setBack] = useState("");
  const [saved, setSaved] = useState(false);
  const set = (change: Partial<TaskInput>) => {
    setSaved(false);
    setInput({ ...input, ...change });
  };

  useEffect(() => {
    if (!task) return;
    getTask(task.id).then(setDetail).catch(() => {});
  }, [task?.id, task?.state, task?.stateReason]);

  const editable = !task || task.state === "queued";

  const submit = (event: FormEvent) => {
    event.preventDefault();
    run(
      task
        ? updateTask(task.id, input).then(() =>
            getTask(task.id).then((next) => {
              setDetail(next);
              setSaved(true);
            }),
          )
        : createTask(projectId, input).then(close),
    );
  };

  return (
    <form className="task" onSubmit={submit}>
      <header>
        <strong>{task ? STATE[task.state] : "New task"}</strong>
        {task?.stateReason && (
          <span className="muted">{capitalize(task.stateReason)}</span>
        )}
        <button type="button" className="quiet" onClick={close}>
          ×
        </button>
      </header>
      <fieldset disabled={!editable}>
        <label>
          Title
          <input
            value={input.title}
            onChange={(e) => set({ title: e.target.value })}
            required
            autoFocus={!task}
          />
        </label>
        <label>
          Description
          <textarea
            value={input.description}
            onChange={(e) => set({ description: e.target.value })}
            rows={7}
          />
        </label>
        <label>
          Exit criteria
          <textarea
            value={input.exitCriteria}
            onChange={(e) => set({ exitCriteria: e.target.value })}
            rows={4}
            placeholder="How the agent proves this task is complete"
          />
        </label>
        <div className="row">
          <label>
            Goal
            <select
              value={input.goalId ?? ""}
              onChange={(e) =>
                set({ goalId: Number(e.target.value) || null })
              }
            >
              <option value="">One-off</option>
              {goals
                .filter((g) => g.projectId === projectId)
                .map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.title}
                  </option>
                ))}
            </select>
          </label>
          <label>
            Agent
            <select
              value={input.agent}
              onChange={(e) => set({ agent: e.target.value })}
            >
              {agents.map((a) => (
                <option key={a.key} value={a.key}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="field">
          <span className="field-label">Repo folder (optional)</span>
          <FolderPicker
            value={input.repo ?? ""}
            onChange={(next) => set({ repo: next.trim() || null })}
            startDir={settings.defaultFolder}
            placeholder={settings.defaultFolder || "/path/to/repo"}
            disabled={!editable}
          />
        </div>
      </fieldset>

      {(editable || (task && task.state !== "done" && task.state !== "canceled")) && (
        <div className="row">
          {editable && (
            <button type="submit">{task ? "Save" : "Add to queue"}</button>
          )}
          {saved && <span className="pass">Saved</span>}
          {task?.state === "queued" && (
            <button type="button" onClick={() => run(startTaskNow(task.id))}>
              Start now
            </button>
          )}
          {task?.sessionId &&
            task.state !== "done" &&
            task.state !== "canceled" && (
              <button
                type="button"
                onClick={() => openSession(task.sessionId!)}
              >
                Go to session
              </button>
            )}
          {task && task.state !== "done" && task.state !== "canceled" && (
            <button
              type="button"
              className="danger"
              onClick={() =>
                askConfirm({
                  title: `Cancel "${task.title}"?`,
                  message:
                    "Are you sure you want to cancel this task and stop its session?",
                  confirmLabel: "Cancel task",
                  onConfirm: () => run(cancelTask(task.id)).then(close),
                })
              }
            >
              Cancel
            </button>
          )}
        </div>
      )}

      {task && (task.prUrl || task.summary) && (
        <section className="review">
          {task.prUrl && (
            <p>
              <strong>PR:</strong>{" "}
              <a href={task.prUrl} target="_blank" rel="noreferrer">
                {task.prUrl}
              </a>
            </p>
          )}
          {task.summary && (
            <div className="field">
              <span className="field-label">Output</span>
              <pre>{task.summary}</pre>
            </div>
          )}
        </section>
      )}

      {task?.state === "review" && (
        <section className="review">
          <div className="row">
            <button
              type="button"
              className="primary"
              title="Mark done after you merge the PR"
              onClick={() => run(markTaskDone(task.id))}
            >
              Mark Done
            </button>
          </div>
          <label>
            Send back: specify changes needed
            <textarea
              value={back}
              onChange={(e) => setBack(e.target.value)}
              rows={3}
            />
          </label>
          <div className="row">
            <button
              type="button"
              disabled={!back.trim()}
              onClick={() =>
                run(sendBack(task.id, back).then(() => setBack("")))
              }
            >
              Send back
            </button>
          </div>
        </section>
      )}

      {task?.state === "needs-you" && (
        <div className="row">
          <button
            type="button"
            className="primary"
            onClick={() => run(continueTask(task.id))}
          >
            Continue
          </button>
          <button type="button" onClick={() => run(markTaskDone(task.id))}>
            Mark Done
          </button>
        </div>
      )}

      {task && (
        <div className="row task-footer">
          <button
            type="button"
            onClick={() =>
              run(archiveTask(task.id, !task.archived)).then(close)
            }
          >
            {task.archived ? "Unarchive" : "Archive"}
          </button>
          <button
            type="button"
            className="danger"
            onClick={() =>
              askConfirm({
                title: `Delete "${task.title}"?`,
                message:
                  "Are you sure you want to permanently delete this task? This cannot be undone.",
                onConfirm: () => run(deleteTask(task.id)).then(close),
              })
            }
          >
            Delete
          </button>
        </div>
      )}

      {detail && detail.events.length > 0 && (
        <ul className="events muted">
          {detail.events.map((event, index) => (
            <li key={index}>
              {new Date(event.at).toLocaleString()} ·{" "}
              {event.reason === "updated" || event.reason === "Updated"
                ? "Updated"
                : `${STATE[event.state]}${event.reason ? ` · ${capitalize(event.reason)}` : ""}`}
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}
