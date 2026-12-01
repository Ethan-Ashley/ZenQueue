import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { Dispatcher } from "../server/dispatcher.ts";
import { createApp } from "../server/http.ts";
import { Sessions } from "../server/sessions.ts";
import { Store } from "../server/store.ts";
import { Tmux } from "../server/tmux.ts";
import type { AgentSetting } from "../server/agents.ts";
import type { Task } from "../shared/types.ts";

const TOKEN = "test-token";
const dataDir = mkdtempSync(path.join(os.tmpdir(), "zq-tasks-"));
const tmux = new Tmux(`zq-test-tasks-${process.pid}`, dataDir);
const AGENTS: Record<string, AgentSetting> = {
  claude: { name: "Claude Code", start: "sleep 60", idFrom: "tool" },
  codex: { name: "Codex", start: "sleep 60", idFrom: "report" },
};
let store: Store;
let server: Server;
let port: number;

async function start() {
  store = new Store(dataDir);
  const sessions = new Sessions({
    store,
    tmux,
    agents: AGENTS,
    dataDir,
    binDir: dataDir,
  });
  server = createApp({
    store,
    sessions,
    dispatcher: new Dispatcher({ store, sessions, dataDir }),
    tmux,
    token: TOKEN,
    webDir: dataDir,
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  port = (server.address() as AddressInfo).port;
}
function stop() {
  server.close();
  server.closeAllConnections();
  store.close();
}
before(start);
after(stop);

async function api(method: string, pathname: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method,
    headers: {
      authorization: `Bearer ${TOKEN}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {
    status: response.status,
    body: response.status === 204 ? null : await response.json(),
  };
}

let count = 0;
const project = async () =>
  (await api("POST", "/api/projects", { name: `P${++count}` })).body
    .id as number;
const task = async (projectId: number, title: string, more = {}) =>
  (
    await api("POST", `/api/projects/${projectId}/tasks`, {
      title,
      description: "",
      exitCriteria: "",
      agent: "claude",
      ...more,
    })
  ).body as Task;
const queue = async (projectId: number) =>
  ((await api("GET", "/api/tasks")).body as Task[])
    .filter((t) => t.projectId === projectId && t.state === "queued")
    .map((t) => t.title);

test("new tasks enter the input queue with title, description, exit criteria, and agent", async () => {
  const p = await project();
  const created = await task(p, " Dark mode ", {
    description: "Add dark theme tokens.",
    exitCriteria: "Passes visual check and unit tests.",
    agent: "codex",
  });
  assert.equal(created.title, "Dark mode");
  assert.equal(created.description, "Add dark theme tokens.");
  assert.equal(created.exitCriteria, "Passes visual check and unit tests.");
  assert.equal(created.agent, "codex");
  assert.equal(created.state, "queued");
  assert.equal(created.position, 1);

  assert.equal(
    (await api("POST", `/api/projects/${p}/tasks`, { title: " " })).status,
    400,
  );
  assert.equal(
    (
      await api("POST", `/api/projects/${p}/tasks`, {
        title: "Bad agent",
        agent: "unknown",
      })
    ).status,
    400,
  );
});

test("the queue keeps the order that the user sets across restarts", async () => {
  const p = await project();
  const [a, b, c] = [
    await task(p, "A"),
    await task(p, "B"),
    await task(p, "C"),
  ];
  assert.deepEqual(await queue(p), ["A", "B", "C"]);

  const order = (ids: number[]) =>
    api("PUT", `/api/projects/${p}/queue`, { ids });
  assert.equal((await order([c.id, b.id, a.id])).status, 204);
  assert.deepEqual(await queue(p), ["C", "B", "A"]);
  assert.equal((await order([c.id, b.id])).status, 400);
  assert.equal((await order([c.id, b.id, b.id])).status, 400);

  stop();
  await start();
  assert.deepEqual(await queue(p), ["C", "B", "A"]);
});

test("a task can be edited while queued, and canceled until done", async () => {
  const p = await project();
  const t = await task(p, "T", { description: "first" });
  const edit = () =>
    api("PUT", `/api/tasks/${t.id}`, {
      title: "T2",
      description: "second",
      exitCriteria: "done",
      agent: "claude",
    });
  assert.equal((await edit()).body.title, "T2");

  const row = store.listTaskRows().find((r) => r.id === t.id)!;
  store.setTask(row, { state: "working", stateReason: "test" });
  assert.equal((await edit()).status, 400);
  assert.equal((await api("POST", `/api/tasks/${t.id}/cancel`)).body.state, "canceled");

  const done = await task(p, "Done");
  assert.equal((await api("POST", `/api/tasks/${done.id}/done`)).body.state, "done");
  assert.equal((await api("POST", `/api/tasks/${done.id}/cancel`)).status, 400);
});

test("a goal groups tasks and deleting it keeps the tasks", async () => {
  const p = await project();
  const goal = (
    await api("POST", `/api/projects/${p}/goals`, {
      title: "Improve mobile UI",
      description: "Polish layout",
    })
  ).body;
  const t = await task(p, "Fix nav", { goalId: goal.id });
  assert.equal(t.goalId, goal.id);

  assert.equal(
    (
      await api("POST", `/api/projects/${await project()}/tasks`, {
        title: "X",
        goalId: goal.id,
      })
    ).status,
    400,
  );
  assert.equal(
    (await api("PUT", `/api/goals/${goal.id}`, { title: "Mobile UI" })).status,
    204,
  );
  assert.equal((await api("DELETE", `/api/goals/${goal.id}`)).status, 204);
  const kept = ((await api("GET", "/api/tasks")).body as Task[]).find(
    (x) => x.id === t.id,
  )!;
  assert.equal(kept.goalId, null);
});

test("a session can create tasks in its project and goal with its own secret", async () => {
  const p = await project();
  const goal = (
    await api("POST", `/api/projects/${p}/goals`, {
      title: "Latency",
      description: "Speed up APIs",
    })
  ).body;
  const row = store.createSession({
    projectId: p,
    goalId: goal.id,
    name: "Scope: Latency",
    folder: os.homedir(),
    agent: "claude",
    agentSessionId: null,
    reportSecret: "secret-123",
  });

  // Wrong secret is rejected
  const bad = await fetch(
    `http://127.0.0.1:${port}/api/session-tasks?session=${row.id}`,
    {
      method: "POST",
      headers: {
        authorization: "Bearer wrong",
        "content-type": "application/json",
      },
      body: JSON.stringify({ title: "Nope" }),
    },
  );
  assert.equal(bad.status, 401);

  // Valid session secret creates task under session's project and goal
  const ok = await fetch(
    `http://127.0.0.1:${port}/api/session-tasks?session=${row.id}`,
    {
      method: "POST",
      headers: {
        authorization: "Bearer secret-123",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        title: "Profile /users endpoint",
        description: "Find slow queries",
        exitCriteria: "p95 under 100ms",
        agent: "codex",
      }),
    },
  );
  assert.equal(ok.status, 201);
  const created = (await ok.json()) as Task;
  assert.equal(created.projectId, p);
  assert.equal(created.goalId, goal.id);
  assert.equal(created.agent, "codex");
  assert.equal(created.state, "queued");
});

test("projects, goals, and tasks in any state can be archived, unarchived, and deleted via API", async () => {
  const p = await project();
  const goal = (
    await api("POST", `/api/projects/${p}/goals`, {
      title: "G",
      description: "",
    })
  ).body;
  const queued = await task(p, "Queued task", { goalId: goal.id });
  const done = await task(p, "Done task");
  await api("POST", `/api/tasks/${done.id}/done`);

  // Archive and unarchive tasks in different states
  for (const id of [queued.id, done.id]) {
    assert.equal(
      (await api("POST", `/api/tasks/${id}/archive`, { archived: true })).body
        .archived,
      true,
    );
    assert.equal(
      (await api("POST", `/api/tasks/${id}/archive`, { archived: false })).body
        .archived,
      false,
    );
  }

  // Archive and unarchive goal and project
  assert.equal(
    (await api("POST", `/api/goals/${goal.id}/archive`, { archived: true }))
      .status,
    204,
  );
  assert.equal(
    (await api("POST", `/api/goals/${goal.id}/archive`, { archived: false }))
      .status,
    204,
  );
  assert.equal(
    (await api("POST", `/api/projects/${p}/archive`, { archived: true }))
      .status,
    204,
  );
  assert.equal(
    (await api("POST", `/api/projects/${p}/archive`, { archived: false }))
      .status,
    204,
  );

  // Permanent task deletion
  assert.equal((await api("DELETE", `/api/tasks/${queued.id}`)).status, 204);
  assert.equal((await api("GET", `/api/tasks/${queued.id}`)).status, 404);
});
