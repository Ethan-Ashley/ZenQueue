import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { Dispatcher } from "../server/dispatcher.ts";
import { createApp } from "../server/http.ts";
import { Sessions } from "../server/sessions.ts";
import { Store } from "../server/store.ts";
import { Tmux } from "../server/tmux.ts";
import type { AgentSetting } from "../server/agents.ts";
import type { Session } from "../shared/types.ts";

const binDir = path.resolve(import.meta.dirname, "../bin");
const AGENTS: Record<string, AgentSetting> = {};

const TOKEN = "test-token";
const dataDir = mkdtempSync(path.join(os.tmpdir(), "zq-sessions-"));
const repoDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "zq-repo-")));
const tmux = new Tmux(`zq-test-sessions-${process.pid}`, dataDir);
let store: Store;
let server: Server;
let port: number;
let projectId: number;

async function start() {
  store = new Store(dataDir);
  const sessions = new Sessions({
    store,
    tmux,
    agents: AGENTS,
    dataDir,
    binDir,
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

before(async () => {
  await start();
  projectId = (await api("POST", "/api/projects", { name: "P" })).body.id;
});
after(async () => {
  stop();
  await tmux.endAll();
});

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
const listed = async () =>
  ((await api("GET", "/api/sessions")).body as Session[]).map((s) => s.id);

function terminal(id: number, query = `token=${TOKEN}`, origin?: string) {
  const ws = new WebSocket(
    `ws://127.0.0.1:${port}/api/sessions/${id}/terminal?cols=80&rows=12&${query}`,
    origin ? { origin } : {},
  );
  let text = "";
  ws.on("message", (bytes) => (text += bytes.toString()));
  const opened = new Promise<boolean>((resolve) => {
    ws.on("open", () => resolve(true));
    ws.on("error", () => resolve(false));
  });
  const until = async (part: string) => {
    for (let i = 0; i < 100 && !text.includes(part); i++)
      await new Promise((r) => setTimeout(r, 50));
    assert.ok(text.includes(part), `the terminal never showed "${part}"`);
  };
  const type = (keys: string) => ws.send(JSON.stringify({ t: "in", d: keys }));
  return { ws, opened, until, type };
}

test("a shell and its output survive a server restart", async () => {
  const created = await api("POST", `/api/projects/${projectId}/sessions`, {
    folder: repoDir,
  });
  assert.equal(created.status, 201);
  const id = created.body.id as number;
  const first = terminal(id);
  await first.opened;
  first.type("echo before-$((1+1))-restart\r");
  await first.until("before-2-restart");

  stop();
  await start();

  assert.deepEqual(await listed(), [id]);
  const second = terminal(id);
  await second.until("before-2-restart");
  second.type("echo after-$((2+2))\r");
  await second.until("after-4");
  second.ws.close();
  await api("DELETE", `/api/sessions/${id}`);
});

test("the terminal refuses a wrong token and another web origin", async () => {
  const id = (await api("POST", `/api/projects/${projectId}/sessions`, {})).body
    .id as number;
  assert.equal(await terminal(id, "token=wrong").opened, false);
  assert.equal(await terminal(id, "").opened, false);
  assert.equal(
    await terminal(id, `token=${TOKEN}`, "https://evil.example").opened,
    false,
  );
  const good = terminal(id, `token=${TOKEN}`, `http://localhost:${port}`);
  assert.equal(await good.opened, true);
  good.ws.close();
  await api("DELETE", `/api/sessions/${id}`);
});

test("a session whose shell exits is ended, and an ended session is not listed", async () => {
  const id = (await api("POST", `/api/projects/${projectId}/sessions`, {})).body
    .id as number;
  const view = terminal(id);
  await view.opened;
  view.type("exit\r");
  for (let i = 0; i < 100 && (await listed()).includes(id); i++)
    await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(await listed(), []);
  assert.equal((await api("DELETE", `/api/sessions/${id}`)).status, 404);
});

test("a session rejects a non-existent folder or missing project", async () => {
  const bad = await api("POST", `/api/projects/${projectId}/sessions`, {
    folder: path.join(repoDir, "missing"),
  });
  assert.equal(bad.status, 400);
  assert.equal(
    (await api("POST", "/api/projects/999/sessions", {})).status,
    400,
  );
  assert.deepEqual(await listed(), []);
});

test("without a folder, a shell starts in the home folder", async () => {
  const bare = (await api("POST", "/api/projects", { name: "Bare" })).body
    .id as number;
  const created = await api("POST", `/api/projects/${bare}/sessions`, {});
  assert.equal(created.status, 201);
  assert.equal(created.body.folder, os.homedir());
  const view = terminal(created.body.id);
  await view.opened;
  view.type("pwd\r");
  await view.until(`${os.homedir()}\r\n`);
  view.ws.close();
  await api("DELETE", `/api/projects/${bare}`);
});

test("deleting a project ends its sessions in tmux", async () => {
  const other = (await api("POST", "/api/projects", { name: "Q" })).body
    .id as number;
  await api("POST", `/api/projects/${other}/sessions`, {});
  assert.equal((await tmux.list())?.length, 1);
  await api("DELETE", `/api/projects/${other}`);
  assert.deepEqual(await tmux.list(), []);
});
