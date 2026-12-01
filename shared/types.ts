/** Strictly a UI umbrella to group goals, tasks, and sessions. */
export interface Project {
  id: number;
  name: string;
  /** True while the project's input queue is kicked off and running. */
  running: boolean;
  archived: boolean;
  createdAt: string;
}

export interface NewProject {
  name: string;
}

export interface Session {
  id: number;
  projectId: number;
  goalId: number | null;
  name: string;
  folder: string;
  createdAt: string;
  /** The program in front in the terminal, for example "zsh". */
  front: string;
  /** The key of the agent setting, or null for a plain shell. */
  agent: string | null;
  /** Key of the agent currently running in this terminal ("claude", "codex"), or null. */
  activeAgent: string | null;
  status: SessionStatus | null;
  statusText: string | null;
  statusAt: string | null;
}

/**
 * What the tool knows about an agent session, from reports only.
 * "idle" means the agent ended its turn and waits for input.
 */
export type SessionStatus =
  | "starting"
  | "working"
  | "permission"
  | "idle"
  | "done"
  | "blocked"
  | "exited"
  | "failed";

export interface Agent {
  key: string;
  name: string;
}

export type PreventSleepMode = "off" | "working" | "always";

export interface AppSettings {
  defaultAgent: string;
  defaultFolder: string;
  maxConcurrentTasks: number;
  maxTasksPerRepo: number;
  useBundledSkills: boolean;
  preventSleep: PreventSleepMode;
}

export interface FolderListing {
  path: string;
  parent: string | null;
  dirs: { name: string; path: string }[];
}

export interface NewSession {
  folder?: string;
  name?: string;
  /** The key of an agent setting. Without it, a plain shell. */
  agent?: string;
  goalId?: number | null;
}

/** A named group of tasks in one project (for example "Improve mobile UI"). */
export interface Goal {
  id: number;
  projectId: number;
  title: string;
  description: string;
  running: boolean;
  archived: boolean;
  createdAt: string;
}

export interface NewGoal {
  title: string;
  description: string;
}

export type TaskState =
  | "queued"
  | "working"
  | "needs-you"
  | "review"
  | "done"
  | "canceled";

export interface Task {
  id: number;
  projectId: number;
  goalId: number | null;
  title: string;
  description: string;
  exitCriteria: string;
  /** Folder path for a code task. Null for a non-code task. */
  repo: string | null;
  /** Agent setting key, for example "claude" or "codex". */
  agent: string;
  state: TaskState;
  stateReason: string | null;
  stateAt: string;
  /** Place in the project's queue, lowest first. Null outside the queue. */
  position: number | null;
  sessionId: number | null;
  prUrl: string | null;
  summary: string | null;
  archived: boolean;
  createdAt: string;
}

export interface TaskInput {
  title: string;
  description: string;
  exitCriteria: string;
  goalId: number | null;
  repo: string | null;
  agent: string;
}

export interface TaskEvent {
  state: TaskState;
  reason: string | null;
  at: string;
}

export interface TaskDetail extends Task {
  events: TaskEvent[];
}
