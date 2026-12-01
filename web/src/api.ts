import type {
  Agent,
  AppSettings,
  FolderListing,
  Goal,
  NewGoal,
  NewProject,
  NewSession,
  Project,
  Session,
  Task,
  TaskDetail,
  TaskInput,
} from "../../shared/types.ts";

const TOKEN_KEY = "zq-token";

export function takeTokenFromAddress(): void {
  const token = new URLSearchParams(location.hash.slice(1)).get("token");
  if (!token) return;
  localStorage.setItem(TOKEN_KEY, token);
  history.replaceState(null, "", location.pathname);
}

export const hasToken = () => localStorage.getItem(TOKEN_KEY) !== null;

async function call<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: {
      authorization: `Bearer ${localStorage.getItem(TOKEN_KEY) ?? ""}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 204) return undefined as T;
  const data = await response.json();
  if (!response.ok)
    throw new Error(data.error ?? `request failed (${response.status})`);
  return data as T;
}

export const listProjects = () => call<Project[]>("GET", "/api/projects");
export const createProject = (input: NewProject) =>
  call<Project>("POST", "/api/projects", input);
export const renameProject = (id: number, name: string) =>
  call<void>("PUT", `/api/projects/${id}`, { name });
export const deleteProject = (id: number) =>
  call<void>("DELETE", `/api/projects/${id}`);
export const archiveProject = (id: number, archived: boolean) =>
  call<void>("POST", `/api/projects/${id}/archive`, { archived });
export const setProjectRunning = (id: number, running: boolean) =>
  call<void>("POST", `/api/projects/${id}/run`, { running });
export const startScoping = (
  projectId: number,
  options: { goalId?: number | null; folder?: string; agent?: string },
) => call<Session>("POST", `/api/projects/${projectId}/scope`, options);

export const listFolders = (dir?: string) =>
  call<FolderListing>(
    "GET",
    dir ? `/api/folders?path=${encodeURIComponent(dir)}` : "/api/folders",
  );
export const getSettings = () => call<AppSettings>("GET", "/api/settings");
export const saveSettings = (input: AppSettings) =>
  call<AppSettings>("PUT", "/api/settings", input);

export const listAgents = () => call<Agent[]>("GET", "/api/agents");
export const listSessions = () => call<Session[]>("GET", "/api/sessions");
export const createSession = (projectId: number, input: NewSession) =>
  call<Session>("POST", `/api/projects/${projectId}/sessions`, input);
export const renameSession = (id: number, name: string) =>
  call<void>("PUT", `/api/sessions/${id}`, { name });
export const endSession = (id: number) =>
  call<void>("DELETE", `/api/sessions/${id}`);

export const listGoals = () => call<Goal[]>("GET", "/api/goals");
export const createGoal = (projectId: number, input: NewGoal) =>
  call<Goal>("POST", `/api/projects/${projectId}/goals`, input);
export const updateGoal = (id: number, input: NewGoal) =>
  call<void>("PUT", `/api/goals/${id}`, input);
export const deleteGoal = (id: number) =>
  call<void>("DELETE", `/api/goals/${id}`);
export const archiveGoal = (id: number, archived: boolean) =>
  call<void>("POST", `/api/goals/${id}/archive`, { archived });
export const setGoalRunning = (id: number, running: boolean) =>
  call<void>("POST", `/api/goals/${id}/run`, { running });
export const orderGoalQueue = (id: number, ids: number[]) =>
  call<void>("PUT", `/api/goals/${id}/queue`, { ids });

export const listTasks = () => call<Task[]>("GET", "/api/tasks");
export const getTask = (id: number) =>
  call<TaskDetail>("GET", `/api/tasks/${id}`);
export const createTask = (projectId: number, input: TaskInput) =>
  call<Task>("POST", `/api/projects/${projectId}/tasks`, input);
export const updateTask = (id: number, input: TaskInput) =>
  call<Task>("PUT", `/api/tasks/${id}`, input);
export const startTaskNow = (id: number) =>
  call<Task>("POST", `/api/tasks/${id}/start`);
export const markTaskDone = (id: number) =>
  call<Task>("POST", `/api/tasks/${id}/done`);
export const cancelTask = (id: number) =>
  call<Task>("POST", `/api/tasks/${id}/cancel`);
export const archiveTask = (id: number, archived: boolean) =>
  call<Task>("POST", `/api/tasks/${id}/archive`, { archived });
export const deleteTask = (id: number) =>
  call<void>("DELETE", `/api/tasks/${id}`);
export const sendBack = (id: number, text: string) =>
  call<Task>("POST", `/api/tasks/${id}/sendback`, { text });
export const continueTask = (id: number) =>
  call<Task>("POST", `/api/tasks/${id}/continue`);
export const orderQueue = (projectId: number, ids: number[]) =>
  call<void>("PUT", `/api/projects/${projectId}/queue`, { ids });

export function terminalAddress(id: number, cols: number, rows: number) {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  const token = encodeURIComponent(localStorage.getItem(TOKEN_KEY) ?? "");
  return `${scheme}://${location.host}/api/sessions/${id}/terminal?cols=${cols}&rows=${rows}&token=${token}`;
}
