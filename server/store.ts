import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AppSettings,
  Goal,
  NewGoal,
  NewProject,
  PreventSleepMode,
  Project,
  SessionStatus,
  Task,
  TaskEvent,
  TaskInput,
  TaskState,
} from "../shared/types.ts";

export interface SessionRow {
  id: number;
  projectId: number;
  goalId: number | null;
  name: string;
  folder: string;
  createdAt: string;
  agent: string | null;
  agentSessionId: string | null;
  reportSecret: string | null;
  status: SessionStatus | null;
  statusText: string | null;
  statusAt: string | null;
}

export interface NewSessionRow {
  projectId: number;
  goalId?: number | null;
  name: string;
  folder: string;
  agent: string | null;
  agentSessionId: string | null;
  reportSecret: string;
}

/** A task with the fields that only the dispatcher uses. */
export interface TaskRow extends Task {
  prompt: string | null;
  seenAt: string | null;
  silent: number;
}

// Each entry runs once, in order. The database's user_version records how many have run.
// Add a new entry for every schema change; never edit an old one.
const MIGRATIONS = [
  `CREATE TABLE project (
     id INTEGER PRIMARY KEY,
     name TEXT NOT NULL UNIQUE,
     created_at TEXT NOT NULL
   );
   CREATE TABLE project_repo (
     project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
     position INTEGER NOT NULL,
     path TEXT NOT NULL,
     PRIMARY KEY (project_id, position)
   );`,
  `CREATE TABLE session (
     id INTEGER PRIMARY KEY,
     project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
     name TEXT NOT NULL,
     folder TEXT NOT NULL,
     created_at TEXT NOT NULL,
     ended_at TEXT
   );`,
  `ALTER TABLE session ADD COLUMN agent TEXT;
   ALTER TABLE session ADD COLUMN agent_session_id TEXT;
   ALTER TABLE session ADD COLUMN report_secret TEXT;
   ALTER TABLE session ADD COLUMN status TEXT;
   ALTER TABLE session ADD COLUMN status_text TEXT;
   ALTER TABLE session ADD COLUMN status_at TEXT;`,
  `CREATE TABLE goal (
     id INTEGER PRIMARY KEY,
     project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
     title TEXT NOT NULL,
     description TEXT NOT NULL,
     created_at TEXT NOT NULL
   );
   CREATE TABLE task (
     id INTEGER PRIMARY KEY,
     project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
     goal_id INTEGER REFERENCES goal(id) ON DELETE SET NULL,
     title TEXT NOT NULL,
     kind TEXT NOT NULL,
     plan_step INTEGER NOT NULL,
     state TEXT NOT NULL,
     state_reason TEXT,
     state_at TEXT NOT NULL,
     position INTEGER,
     created_at TEXT NOT NULL
   );
   CREATE TABLE task_wait (
     task_id INTEGER NOT NULL REFERENCES task(id) ON DELETE CASCADE,
     waits_for INTEGER NOT NULL REFERENCES task(id) ON DELETE CASCADE,
     PRIMARY KEY (task_id, waits_for)
   );
   CREATE TABLE task_event (
     id INTEGER PRIMARY KEY,
     task_id INTEGER NOT NULL REFERENCES task(id) ON DELETE CASCADE,
     state TEXT NOT NULL,
     reason TEXT,
     at TEXT NOT NULL
   );`,
  `UPDATE task SET state = 'canceled' WHERE state = 'cancelled';
   UPDATE task_event SET state = 'canceled' WHERE state = 'cancelled';
   UPDATE task_event SET reason = 'canceled by the user' WHERE reason = 'cancelled by the user';`,
  `ALTER TABLE task ADD COLUMN repo TEXT;
   CREATE TABLE subtask (
     id INTEGER PRIMARY KEY,
     task_id INTEGER NOT NULL REFERENCES task(id) ON DELETE CASCADE,
     repo TEXT NOT NULL,
     state TEXT NOT NULL,
     needs TEXT,
     state_at TEXT NOT NULL,
     session_id INTEGER,
     prompt TEXT,
     seen_at TEXT,
     silent INTEGER NOT NULL DEFAULT 0
   );`,
  `UPDATE subtask SET state = 'reviewing' WHERE state = 'checking';
   UPDATE task_event SET reason = replace(reason, 'subtask checking', 'subtask reviewing');
   ALTER TABLE project ADD COLUMN checks TEXT NOT NULL DEFAULT '';
   ALTER TABLE project ADD COLUMN retry_limit INTEGER NOT NULL DEFAULT 3;
   ALTER TABLE task ADD COLUMN checks TEXT NOT NULL DEFAULT '';
   ALTER TABLE subtask ADD COLUMN retries INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE project ADD COLUMN validation TEXT NOT NULL DEFAULT '';
   ALTER TABLE task ADD COLUMN validation TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE project ADD COLUMN worktrees INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE project ADD COLUMN running INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE session ADD COLUMN goal_id INTEGER REFERENCES goal(id) ON DELETE SET NULL;
   ALTER TABLE task ADD COLUMN description TEXT NOT NULL DEFAULT '';
   ALTER TABLE task ADD COLUMN exit_criteria TEXT NOT NULL DEFAULT '';
   ALTER TABLE task ADD COLUMN agent TEXT NOT NULL DEFAULT 'claude';
   ALTER TABLE task ADD COLUMN session_id INTEGER;
   ALTER TABLE task ADD COLUMN pr_url TEXT;
   ALTER TABLE task ADD COLUMN summary TEXT;
   ALTER TABLE task ADD COLUMN prompt TEXT;
   ALTER TABLE task ADD COLUMN seen_at TEXT;
   ALTER TABLE task ADD COLUMN silent INTEGER NOT NULL DEFAULT 0;
   UPDATE task SET state = 'queued' WHERE state IN ('draft', 'queue');`,
  `CREATE TABLE app_setting (
     key TEXT PRIMARY KEY,
     value TEXT NOT NULL
   );`,
  `ALTER TABLE project ADD COLUMN archived_at TEXT;
   ALTER TABLE goal ADD COLUMN archived_at TEXT;
   ALTER TABLE task ADD COLUMN archived_at TEXT;`,
  `UPDATE session SET name = 'Shell' WHERE name = 'shell';`,
  `ALTER TABLE goal ADD COLUMN running INTEGER NOT NULL DEFAULT 0;`,
];

export class Store {
  #db: DatabaseSync;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.#db = new DatabaseSync(path.join(dataDir, "state.db"));
    this.#db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.#migrate();
  }

  close(): void {
    this.#db.close();
  }

  #transaction<T>(work: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  #migrate(): void {
    const { user_version: done } = this.#db
      .prepare("PRAGMA user_version")
      .get() as { user_version: number };
    for (let i = done; i < MIGRATIONS.length; i++) {
      this.#transaction(() => {
        this.#db.exec(MIGRATIONS[i]);
        this.#db.exec(`PRAGMA user_version = ${i + 1}`);
      });
    }
  }

  getSettings(): AppSettings {
    const rows = this.#db
      .prepare("SELECT key, value FROM app_setting")
      .all() as { key: string; value: string }[];
    const map = new Map(rows.map((r) => [r.key, r.value]));
    const positiveInt = (key: string, fallback: number) => {
      const n = Number(map.get(key));
      return Number.isInteger(n) && n >= 1 ? n : fallback;
    };
    const rawSleep = map.get("preventSleep");
    const preventSleep: PreventSleepMode =
      rawSleep === "working" || rawSleep === "always" ? rawSleep : "off";
    return {
      defaultAgent: map.get("defaultAgent") ?? "claude",
      defaultFolder: map.get("defaultFolder") ?? os.homedir(),
      maxConcurrentTasks: positiveInt("maxConcurrentTasks", 3),
      maxTasksPerRepo: positiveInt("maxTasksPerRepo", 1),
      useBundledSkills: map.get("useBundledSkills") !== "false",
      preventSleep,
    };
  }

  setSettings(input: AppSettings): AppSettings {
    this.#transaction(() => {
      const upsert = this.#db.prepare(
        `INSERT INTO app_setting (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      );
      upsert.run("defaultAgent", input.defaultAgent);
      upsert.run("defaultFolder", input.defaultFolder);
      upsert.run("maxConcurrentTasks", String(input.maxConcurrentTasks));
      upsert.run("maxTasksPerRepo", String(input.maxTasksPerRepo));
      upsert.run("useBundledSkills", input.useBundledSkills ? "true" : "false");
      upsert.run("preventSleep", input.preventSleep);
    });
    return this.getSettings();
  }

  listProjects(): Project[] {
    const rows = this.#db
      .prepare(
        "SELECT id, name, running, archived_at, created_at FROM project ORDER BY name",
      )
      .all() as {
      id: number;
      name: string;
      running: number;
      archived_at: string | null;
      created_at: string;
    }[];
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      running: row.running === 1,
      archived: row.archived_at !== null,
      createdAt: row.created_at,
    }));
  }

  createProject(input: NewProject): Project {
    const createdAt = new Date().toISOString();
    const { lastInsertRowid } = this.#db
      .prepare("INSERT INTO project (name, created_at) VALUES (?, ?)")
      .run(input.name, createdAt);
    return {
      id: Number(lastInsertRowid),
      name: input.name,
      running: false,
      archived: false,
      createdAt,
    };
  }

  setProjectRunning(id: number, running: boolean): boolean {
    return (
      this.#db
        .prepare("UPDATE project SET running = ? WHERE id = ?")
        .run(running ? 1 : 0, id).changes > 0
    );
  }

  renameProject(id: number, name: string): boolean {
    return (
      this.#db
        .prepare("UPDATE project SET name = ? WHERE id = ?")
        .run(name, id).changes > 0
    );
  }

  setProjectArchived(id: number, archived: boolean): boolean {
    return (
      this.#db
        .prepare(
          "UPDATE project SET archived_at = ?, running = CASE WHEN ? IS NOT NULL THEN 0 ELSE running END WHERE id = ?",
        )
        .run(archived ? new Date().toISOString() : null, archived ? 1 : null, id)
        .changes > 0
    );
  }

  deleteProject(id: number): boolean {
    return (
      this.#db.prepare("DELETE FROM project WHERE id = ?").run(id).changes > 0
    );
  }

  /** Sessions that have not ended. */
  listSessions(): SessionRow[] {
    return this.#db
      .prepare(
        `SELECT id, project_id AS projectId, goal_id AS goalId, name, folder,
                created_at AS createdAt, agent, agent_session_id AS agentSessionId,
                report_secret AS reportSecret, status, status_text AS statusText,
                status_at AS statusAt
         FROM session WHERE ended_at IS NULL ORDER BY id`,
      )
      .all() as unknown as SessionRow[];
  }

  createSession(input: NewSessionRow): SessionRow {
    const now = new Date().toISOString();
    const status = input.agent ? "starting" : null;
    const goalId = input.goalId ?? null;
    const { lastInsertRowid } = this.#db
      .prepare(
        `INSERT INTO session (project_id, goal_id, name, folder, created_at, agent,
                              agent_session_id, report_secret, status, status_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.projectId,
        goalId,
        input.name,
        input.folder,
        now,
        input.agent,
        input.agentSessionId,
        input.reportSecret,
        status,
        now,
      );
    return {
      ...input,
      goalId,
      id: Number(lastInsertRowid),
      createdAt: now,
      status,
      statusText: null,
      statusAt: now,
    };
  }

  setSessionStatus(id: number, status: SessionStatus, text: string | null) {
    this.#db
      .prepare(
        "UPDATE session SET status = ?, status_text = ?, status_at = ? WHERE id = ?",
      )
      .run(status, text, new Date().toISOString(), id);
  }

  setSessionAgent(id: number, agent: string) {
    this.#db
      .prepare("UPDATE session SET agent = ? WHERE id = ?")
      .run(agent, id);
  }

  setAgentSessionId(id: number, agentSessionId: string) {
    this.#db
      .prepare("UPDATE session SET agent_session_id = ? WHERE id = ?")
      .run(agentSessionId, id);
  }

  renameSession(id: number, name: string): boolean {
    return (
      this.#db
        .prepare(
          "UPDATE session SET name = ? WHERE id = ? AND ended_at IS NULL",
        )
        .run(name, id).changes > 0
    );
  }

  endSession(id: number): boolean {
    return (
      this.#db
        .prepare(
          "UPDATE session SET ended_at = ? WHERE id = ? AND ended_at IS NULL",
        )
        .run(new Date().toISOString(), id).changes > 0
    );
  }

  listGoals(): Goal[] {
    const rows = this.#db
      .prepare(
        `SELECT id, project_id AS projectId, title, description, running,
                archived_at AS archivedAt, created_at AS createdAt
         FROM goal ORDER BY id`,
      )
      .all() as {
      id: number;
      projectId: number;
      title: string;
      description: string;
      running: number;
      archivedAt: string | null;
      createdAt: string;
    }[];
    return rows.map(({ running, archivedAt, ...goal }) => ({
      ...goal,
      running: running === 1,
      archived: archivedAt !== null,
    }));
  }

  createGoal(projectId: number, input: NewGoal): Goal {
    const createdAt = new Date().toISOString();
    const { lastInsertRowid } = this.#db
      .prepare(
        "INSERT INTO goal (project_id, title, description, created_at) VALUES (?, ?, ?, ?)",
      )
      .run(projectId, input.title, input.description, createdAt);
    return {
      id: Number(lastInsertRowid),
      projectId,
      ...input,
      running: false,
      archived: false,
      createdAt,
    };
  }

  updateGoal(id: number, input: NewGoal): boolean {
    return (
      this.#db
        .prepare("UPDATE goal SET title = ?, description = ? WHERE id = ?")
        .run(input.title, input.description, id).changes > 0
    );
  }

  setGoalRunning(id: number, running: boolean): boolean {
    return (
      this.#db
        .prepare("UPDATE goal SET running = ? WHERE id = ?")
        .run(running ? 1 : 0, id).changes > 0
    );
  }

  setGoalArchived(id: number, archived: boolean): boolean {
    return (
      this.#db
        .prepare(
          "UPDATE goal SET archived_at = ?, running = CASE WHEN ? IS NOT NULL THEN 0 ELSE running END WHERE id = ?",
        )
        .run(archived ? new Date().toISOString() : null, archived ? 1 : null, id)
        .changes > 0
    );
  }

  deleteGoal(id: number): boolean {
    return (
      this.#db.prepare("DELETE FROM goal WHERE id = ?").run(id).changes > 0
    );
  }

  listTaskRows(): TaskRow[] {
    const rows = this.#db
      .prepare(
        `SELECT id, project_id AS projectId, goal_id AS goalId, title, description,
                exit_criteria AS exitCriteria, repo, agent, state, state_reason AS stateReason,
                state_at AS stateAt, position, session_id AS sessionId, pr_url AS prUrl,
                summary, archived_at AS archivedAt, prompt, seen_at AS seenAt, silent,
                created_at AS createdAt
         FROM task ORDER BY position IS NULL, position, id`,
      )
      .all() as (Omit<TaskRow, "archived"> & { archivedAt: string | null })[];
    return rows.map(({ archivedAt, ...row }) => ({
      ...row,
      archived: archivedAt !== null,
    }));
  }

  listTasks(): Task[] {
    return this.listTaskRows().map(
      ({ prompt: _p, seenAt: _s, silent: _n, ...task }) => task,
    );
  }

  /** Creates a new task at the end of the project's input queue. */
  createTask(projectId: number, input: TaskInput): number {
    return this.#transaction(() => {
      const now = new Date().toISOString();
      const { lastInsertRowid } = this.#db
        .prepare(
          `INSERT INTO task (project_id, goal_id, title, description, exit_criteria, repo, agent,
                             kind, plan_step, state, state_reason, state_at, position, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'build', 0, 'queued', 'Added to the queue', ?,
                   (SELECT COALESCE(MAX(position), 0) + 1 FROM task WHERE project_id = ?), ?)`,
        )
        .run(
          projectId,
          input.goalId,
          input.title,
          input.description,
          input.exitCriteria,
          input.repo,
          input.agent,
          now,
          projectId,
          now,
        );
      const id = Number(lastInsertRowid);
      this.#db
        .prepare(
          "INSERT INTO task_event (task_id, state, reason, at) VALUES (?, 'queued', 'Created', ?)",
        )
        .run(id, now);
      return id;
    });
  }

  updateTask(id: number, input: TaskInput): void {
    this.#transaction(() => {
      this.#db
        .prepare(
          `UPDATE task SET goal_id = ?, title = ?, description = ?, exit_criteria = ?,
                           repo = ?, agent = ? WHERE id = ?`,
        )
        .run(
          input.goalId,
          input.title,
          input.description,
          input.exitCriteria,
          input.repo,
          input.agent,
          id,
        );
      this.#db
        .prepare(
          `INSERT INTO task_event (task_id, state, reason, at)
           SELECT id, state, 'updated', ? FROM task WHERE id = ?`,
        )
        .run(new Date().toISOString(), id);
    });
  }

  /** Updates dispatcher-owned fields on a task and records an event if state or reason changed. */
  setTask(
    row: TaskRow,
    change: Partial<
      Pick<
        TaskRow,
        | "state"
        | "stateReason"
        | "sessionId"
        | "prUrl"
        | "summary"
        | "prompt"
        | "seenAt"
        | "silent"
      >
    >,
  ): void {
    const next = { ...row, ...change };
    const moved =
      next.state !== row.state || next.stateReason !== row.stateReason;
    this.#transaction(() => {
      const now = new Date().toISOString();
      this.#db
        .prepare(
          `UPDATE task SET state = ?, state_reason = ?, state_at = ?,
                           position = CASE
                             WHEN ? = 'queued' AND position IS NULL THEN
                               (SELECT COALESCE(MAX(position), 0) + 1 FROM task AS other
                                WHERE other.project_id = task.project_id)
                             WHEN ? = 'queued' THEN position
                             ELSE NULL
                           END,
                           session_id = ?, pr_url = ?, summary = ?,
                           prompt = ?, seen_at = ?, silent = ?
           WHERE id = ?`,
        )
        .run(
          next.state,
          next.stateReason,
          moved ? now : row.stateAt,
          next.state,
          next.state,
          next.sessionId,
          next.prUrl,
          next.summary,
          next.prompt,
          next.seenAt,
          next.silent,
          row.id,
        );
      if (moved)
        this.#db
          .prepare(
            "INSERT INTO task_event (task_id, state, reason, at) VALUES (?, ?, ?, ?)",
          )
          .run(row.id, next.state, next.stateReason, now);
    });
  }

  setTaskArchived(id: number, archived: boolean): boolean {
    return (
      this.#db
        .prepare("UPDATE task SET archived_at = ? WHERE id = ?")
        .run(archived ? new Date().toISOString() : null, id).changes > 0
    );
  }

  deleteTask(id: number): boolean {
    return (
      this.#db.prepare("DELETE FROM task WHERE id = ?").run(id).changes > 0
    );
  }

  orderQueue(ids: number[]): void {
    this.#transaction(() => {
      const set = this.#db.prepare("UPDATE task SET position = ? WHERE id = ?");
      ids.forEach((id, index) => set.run(index + 1, id));
    });
  }

  taskEvents(id: number): TaskEvent[] {
    return this.#db
      .prepare(
        "SELECT state, reason, at FROM task_event WHERE task_id = ? ORDER BY id",
      )
      .all(id) as unknown as TaskEvent[];
  }
}
