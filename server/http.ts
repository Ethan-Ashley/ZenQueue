import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { readdir, readFile, stat } from "node:fs/promises";
import { timingSafeEqual } from "node:crypto";
import os from "node:os";
import path from "node:path";
import type { Store } from "./store.ts";
import type { Sessions } from "./sessions.ts";
import type { Tmux } from "./tmux.ts";
import { attachTerminals } from "./terminal.ts";
import { Refused, type Dispatcher } from "./dispatcher.ts";
import type {
  NewGoal,
  NewProject,
  NewSession,
  TaskInput,
} from "../shared/types.ts";

export interface AppOptions {
  store: Store;
  sessions: Sessions;
  dispatcher: Dispatcher;
  tmux: Tmux;
  token: string;
  webDir: string;
  onSettingsChange?: () => void;
}

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".map": "application/json",
};

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const hostnameOf = (hostHeader: string) => hostHeader.replace(/:\d+$/, "");

function assertLocal(req: IncomingMessage): void {
  if (!LOCAL_HOSTS.has(hostnameOf(req.headers.host ?? "")))
    throw new HttpError(403, "host not allowed");
  const origin = req.headers.origin;
  if (origin !== undefined) {
    let hostname: string;
    try {
      hostname = new URL(origin).host;
    } catch {
      throw new HttpError(403, "origin not allowed");
    }
    if (!LOCAL_HOSTS.has(hostnameOf(hostname)))
      throw new HttpError(403, "origin not allowed");
  }
}

function assertToken(given: Buffer, token: string): void {
  const expected = Buffer.from(token);
  if (given.length !== expected.length || !timingSafeEqual(given, expected))
    throw new HttpError(401, "token required");
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  if (!(req.headers["content-type"] ?? "").startsWith("application/json")) {
    throw new HttpError(415, "content-type must be application/json");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw new HttpError(413, "body too large");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "body is not JSON");
  }
}

function parseNewProject(body: unknown): NewProject {
  const { name } = (body ?? {}) as Record<string, unknown>;
  if (typeof name !== "string" || !name.trim())
    throw new HttpError(400, "name is required");
  return { name: name.trim() };
}

function parseGoal(body: unknown): NewGoal {
  const { title, description } = (body ?? {}) as Record<string, unknown>;
  if (typeof title !== "string" || !title.trim())
    throw new HttpError(400, "a goal needs a title");
  if (description !== undefined && typeof description !== "string")
    throw new HttpError(400, "description must be text");
  return { title: title.trim(), description: (description ?? "").trim() };
}

function parseTask(
  body: unknown,
  defaultAgent: string,
  defaultGoalId: number | null = null,
): TaskInput {
  const { title, description, exitCriteria, goalId, repo, agent } = (body ??
    {}) as Record<string, unknown>;
  if (
    typeof title !== "string" ||
    typeof (description ?? "") !== "string" ||
    typeof (exitCriteria ?? "") !== "string" ||
    (goalId != null && !Number.isInteger(goalId)) ||
    (repo != null && typeof repo !== "string") ||
    (agent !== undefined && typeof agent !== "string")
  )
    throw new HttpError(400, "invalid task fields");
  return {
    title: title.trim(),
    description: ((description as string | undefined) ?? "").trim(),
    exitCriteria: ((exitCriteria as string | undefined) ?? "").trim(),
    goalId:
      goalId !== undefined ? (goalId as number | null) : defaultGoalId,
    repo: (repo as string | null | undefined)?.trim() || null,
    agent: (agent as string | undefined)?.trim() || defaultAgent,
  };
}

async function taskApi(
  req: IncomingMessage,
  url: URL,
  options: AppOptions,
): Promise<[number, unknown] | undefined> {
  const { store, dispatcher } = options;
  const route = `${req.method} ${url.pathname}`;
  const [, kind, id, part] =
    /^\/api\/(projects|goals|tasks)\/(\d+)(?:\/(\w+))?$/.exec(url.pathname) ??
    [];
  const key = `${req.method} ${kind}${part ? `/${part}` : ""}`;
  const n = Number(id);
  try {
    if (route === "GET /api/goals") return [200, store.listGoals()];
    if (route === "GET /api/tasks") return [200, store.listTasks()];
    if (key === "POST projects/goals") {
      if (!store.listProjects().some((p) => p.id === n))
        throw new Refused("no such project");
      return [201, store.createGoal(n, parseGoal(await readJson(req)))];
    }
    if (key === "PUT goals" || key === "DELETE goals") {
      const found =
        req.method === "PUT"
          ? store.updateGoal(n, parseGoal(await readJson(req)))
          : store.deleteGoal(n);
      if (!found) throw new HttpError(404, "no such goal");
      return [204, null];
    }
    if (key === "POST goals/archive") {
      const { archived } = ((await readJson(req)) ?? {}) as {
        archived?: unknown;
      };
      if (typeof archived !== "boolean")
        throw new HttpError(400, "archived must be true or false");
      if (!store.setGoalArchived(n, archived))
        throw new HttpError(404, "no such goal");
      return [204, null];
    }
    if (key === "POST goals/run") {
      const { running } = ((await readJson(req)) ?? {}) as {
        running?: unknown;
      };
      if (typeof running !== "boolean")
        throw new HttpError(400, "running must be true or false");
      dispatcher.setGoalRunning(n, running);
      if (running) await dispatcher.tick();
      return [204, null];
    }
    if (key === "PUT goals/queue") {
      const { ids } = ((await readJson(req)) ?? {}) as { ids?: unknown };
      if (!Array.isArray(ids) || !ids.every(Number.isInteger))
        throw new HttpError(400, "ids must be a list of task IDs");
      dispatcher.orderGoalQueue(n, ids);
      return [204, null];
    }
    if (key === "POST projects/archive") {
      const { archived } = ((await readJson(req)) ?? {}) as {
        archived?: unknown;
      };
      if (typeof archived !== "boolean")
        throw new HttpError(400, "archived must be true or false");
      if (!store.setProjectArchived(n, archived))
        throw new HttpError(404, "no such project");
      if (archived) await options.sessions.endForProject(n);
      return [204, null];
    }
    if (key === "POST projects/run") {
      const { running } = ((await readJson(req)) ?? {}) as {
        running?: unknown;
      };
      if (typeof running !== "boolean")
        throw new HttpError(400, "running must be true or false");
      dispatcher.setRunning(n, running);
      if (running) await dispatcher.tick();
      return [204, null];
    }
    if (key === "POST projects/scope") {
      const { goalId, folder, agent } = ((await readJson(req)) ?? {}) as {
        goalId?: unknown;
        folder?: unknown;
        agent?: unknown;
      };
      if (
        (goalId != null && !Number.isInteger(goalId)) ||
        (folder !== undefined && typeof folder !== "string") ||
        (agent !== undefined && typeof agent !== "string")
      )
        throw new HttpError(400, "invalid scope options");
      const { reportSecret: _r, agentSessionId: _a, ...session } =
        await dispatcher.startScoping(n, {
          goalId: (goalId as number | null | undefined) ?? null,
          folder,
          agent,
        });
      return [201, session];
    }
    if (key === "POST projects/tasks")
      return [
        201,
        dispatcher.create(
          n,
          parseTask(await readJson(req), store.getSettings().defaultAgent),
        ),
      ];
    if (key === "PUT projects/queue") {
      const { ids } = ((await readJson(req)) ?? {}) as { ids?: unknown };
      if (!Array.isArray(ids) || !ids.every(Number.isInteger))
        throw new HttpError(400, "ids must be a list of task IDs");
      dispatcher.orderQueue(n, ids);
      return [204, null];
    }
    if (key === "GET tasks") {
      if (!store.listTasks().some((t) => t.id === n))
        throw new HttpError(404, "no such task");
      return [200, dispatcher.detail(n)];
    }
    if (key === "PUT tasks")
      return [
        200,
        dispatcher.update(
          n,
          parseTask(await readJson(req), store.getSettings().defaultAgent),
        ),
      ];
    if (key === "POST tasks/start")
      return [200, await dispatcher.startNow(n)];
    if (key === "POST tasks/done") return [200, await dispatcher.done(n)];
    if (key === "POST tasks/cancel") return [200, await dispatcher.cancel(n)];
    if (key === "POST tasks/archive") {
      const { archived } = ((await readJson(req)) ?? {}) as {
        archived?: unknown;
      };
      if (typeof archived !== "boolean")
        throw new HttpError(400, "archived must be true or false");
      return [200, await dispatcher.setTaskArchived(n, archived)];
    }
    if (key === "DELETE tasks") {
      await dispatcher.deleteTask(n);
      return [204, null];
    }
    if (key === "POST tasks/continue") return [200, dispatcher.continue(n)];
    if (key === "POST tasks/sendback") {
      const { text } = ((await readJson(req)) ?? {}) as { text?: unknown };
      return [
        200,
        await dispatcher.sendBack(n, typeof text === "string" ? text : ""),
      ];
    }
  } catch (error) {
    if (error instanceof Refused || error instanceof RangeError)
      throw new HttpError(400, error.message);
    throw error;
  }
  return undefined;
}

async function api(
  req: IncomingMessage,
  url: URL,
  options: AppOptions,
): Promise<[number, unknown]> {
  const { store, sessions, dispatcher, token } = options;
  const route = `${req.method} ${url.pathname}`;
  const bearer = (req.headers.authorization ?? "").replace(/^Bearer /, "");

  // Session-authenticated endpoints: never receive or require the browser page token.
  if (route === "POST /api/report") {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    try {
      const accepted = sessions.report(
        Number(url.searchParams.get("session")),
        bearer,
        url.searchParams.get("event") ?? "",
        Buffer.concat(chunks).toString("utf8").slice(0, 100_000),
        url.searchParams.get("agent") ?? "",
      );
      if (!accepted) throw new HttpError(401, "report secret required");
    } catch (error) {
      if (error instanceof RangeError) throw new HttpError(400, error.message);
      throw error;
    }
    return [204, null];
  }

  if (route === "POST /api/session-tasks") {
    const row = sessions.verifySecret(
      Number(url.searchParams.get("session")),
      bearer,
    );
    if (!row) throw new HttpError(401, "session secret required");
    try {
      const input = parseTask(
        await readJson(req),
        store.getSettings().defaultAgent,
        row.goalId,
      );
      return [201, dispatcher.create(row.projectId, input)];
    } catch (error) {
      if (error instanceof Refused) throw new HttpError(400, error.message);
      throw error;
    }
  }

  assertToken(Buffer.from(bearer), token);
  const taskResult = await taskApi(req, url, options);
  if (taskResult) return taskResult;

  if (route === "GET /api/folders") {
    const requested = url.searchParams.get("path")?.trim();
    const fallback = store.getSettings().defaultFolder || os.homedir();
    const target = path.resolve(requested || fallback);
    const info = await stat(target).catch(() => null);
    if (!info?.isDirectory())
      throw new HttpError(400, `not a folder on this machine: ${target}`);
    const entries = await readdir(target, { withFileTypes: true }).catch(
      () => [],
    );
    const dirs = entries
      .filter((e) => e.isDirectory() && !e.name.startsWith("."))
      .map((e) => ({ name: e.name, path: path.join(target, e.name) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const parent = path.dirname(target);
    return [200, { path: target, parent: parent === target ? null : parent, dirs }];
  }
  if (route === "GET /api/settings") return [200, store.getSettings()];
  if (route === "PUT /api/settings") {
    const {
      defaultAgent,
      defaultFolder,
      maxConcurrentTasks,
      maxTasksPerRepo,
      useBundledSkills,
      preventSleep,
    } = ((await readJson(req)) ?? {}) as Record<string, unknown>;
    const current = store.getSettings();
    const nextConcurrent =
      maxConcurrentTasks === undefined
        ? current.maxConcurrentTasks
        : maxConcurrentTasks;
    const nextPerRepo =
      maxTasksPerRepo === undefined ? current.maxTasksPerRepo : maxTasksPerRepo;
    const nextUseSkills =
      useBundledSkills === undefined
        ? current.useBundledSkills
        : useBundledSkills;
    const nextPreventSleep =
      preventSleep === undefined ? current.preventSleep : preventSleep;
    if (
      typeof defaultAgent !== "string" ||
      !sessions.hasAgent(defaultAgent.trim())
    )
      throw new HttpError(400, "defaultAgent must be a known agent");
    if (
      typeof defaultFolder !== "string" ||
      !path.isAbsolute(defaultFolder.trim())
    )
      throw new HttpError(400, "defaultFolder must be an absolute path");
    if (!Number.isInteger(nextConcurrent) || (nextConcurrent as number) < 1)
      throw new HttpError(400, "maxConcurrentTasks must be at least 1");
    if (!Number.isInteger(nextPerRepo) || (nextPerRepo as number) < 1)
      throw new HttpError(400, "maxTasksPerRepo must be at least 1");
    if (typeof nextUseSkills !== "boolean")
      throw new HttpError(400, "useBundledSkills must be true or false");
    if (
      nextPreventSleep !== "off" &&
      nextPreventSleep !== "working" &&
      nextPreventSleep !== "always"
    )
      throw new HttpError(
        400,
        "preventSleep must be 'off', 'working', or 'always'",
      );
    const info = await stat(defaultFolder.trim()).catch(() => null);
    if (!info?.isDirectory())
      throw new HttpError(
        400,
        `not a folder on this machine: ${defaultFolder.trim()}`,
      );
    const saved = store.setSettings({
      defaultAgent: defaultAgent.trim(),
      defaultFolder: defaultFolder.trim(),
      maxConcurrentTasks: nextConcurrent as number,
      maxTasksPerRepo: nextPerRepo as number,
      useBundledSkills: nextUseSkills,
      preventSleep: nextPreventSleep,
    });
    options.onSettingsChange?.();
    return [200, saved];
  }
  if (route === "GET /api/agents") return [200, sessions.agents()];
  if (route === "GET /api/projects") return [200, store.listProjects()];
  if (route === "POST /api/projects") {
    const input = parseNewProject(await readJson(req));
    try {
      return [201, store.createProject(input)];
    } catch (error) {
      if (String(error).includes("UNIQUE"))
        throw new HttpError(409, `a project named "${input.name}" exists`);
      throw error;
    }
  }
  if (route === "GET /api/sessions") return [200, await sessions.list()];
  const sessionId = /^\/api\/sessions\/(\d+)$/.exec(url.pathname)?.[1];
  if (req.method === "PUT" && sessionId) {
    const { name } = ((await readJson(req)) ?? {}) as { name?: unknown };
    if (typeof name !== "string" || !name.trim())
      throw new HttpError(400, "a session needs a name");
    if (!store.renameSession(Number(sessionId), name.trim()))
      throw new HttpError(404, "no such session");
    return [204, null];
  }
  if (req.method === "DELETE" && sessionId) {
    if (!(await sessions.end(Number(sessionId))))
      throw new HttpError(404, "no such session");
    return [204, null];
  }
  const owner = /^\/api\/projects\/(\d+)\/sessions$/.exec(url.pathname)?.[1];
  if (req.method === "POST" && owner) {
    const input = ((await readJson(req)) ?? {}) as NewSession;
    const { folder, name, agent, goalId } = input;
    if (
      [folder, name, agent].some(
        (v) => v !== undefined && typeof v !== "string",
      ) ||
      (goalId != null && !Number.isInteger(goalId))
    )
      throw new HttpError(400, "invalid session fields");
    try {
      const { reportSecret: _r, agentSessionId: _a, ...created } =
        await sessions.create(Number(owner), { folder, name, agent, goalId });
      return [201, created];
    } catch (error) {
      if (error instanceof RangeError) throw new HttpError(400, error.message);
      throw error;
    }
  }
  const projectId = /^\/api\/projects\/(\d+)$/.exec(url.pathname)?.[1];
  if (req.method === "PUT" && projectId) {
    const input = parseNewProject(await readJson(req));
    try {
      if (!store.renameProject(Number(projectId), input.name))
        throw new HttpError(404, "no such project");
      return [204, null];
    } catch (error) {
      if (String(error).includes("UNIQUE"))
        throw new HttpError(409, `a project named "${input.name}" exists`);
      throw error;
    }
  }
  if (req.method === "DELETE" && projectId) {
    await sessions.endForProject(Number(projectId));
    dispatcher.forgetProject(Number(projectId));
    if (!store.deleteProject(Number(projectId)))
      throw new HttpError(404, "no such project");
    return [204, null];
  }
  throw new HttpError(404, "no such route");
}

async function staticFile(url: URL, webDir: string): Promise<[Buffer, string]> {
  const relative = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  const file = path.join(webDir, relative);
  if (!file.startsWith(webDir + path.sep))
    throw new HttpError(404, "not found");
  try {
    return [
      await readFile(file),
      CONTENT_TYPES[path.extname(file)] ?? "application/octet-stream",
    ];
  } catch {
    throw new HttpError(404, "not found");
  }
}

export function createApp(options: AppOptions): Server {
  const send = (res: ServerResponse, status: number, body: unknown) => {
    if (body === null) return res.writeHead(status).end();
    res
      .writeHead(status, { "content-type": "application/json" })
      .end(JSON.stringify(body));
  };
  const server = createServer(async (req, res) => {
    try {
      assertLocal(req);
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname.startsWith("/api/")) {
        const [status, body] = await api(req, url, options);
        return send(res, status, body);
      }
      if (req.method !== "GET") throw new HttpError(405, "method not allowed");
      const [content, type] = await staticFile(url, options.webDir);
      res.writeHead(200, { "content-type": type }).end(content);
    } catch (error) {
      if (error instanceof HttpError)
        return send(res, error.status, { error: error.message });
      console.error(error);
      send(res, 500, { error: "internal error" });
    }
  });
  attachTerminals(server, options.sessions, options.tmux, (req, url) => {
    assertLocal(req);
    assertToken(
      Buffer.from(url.searchParams.get("token") ?? ""),
      options.token,
    );
  });
  return server;
}
