import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import type { AgentSetting } from "../server/agents.ts";
import { Dispatcher } from "../server/dispatcher.ts";
import { createApp } from "../server/http.ts";
import { Sessions } from "../server/sessions.ts";
import { Store } from "../server/store.ts";
import { Tmux } from "../server/tmux.ts";
import type { Session } from "../shared/types.ts";

const TOKEN = "test-token";
const binDir = path.resolve(import.meta.dirname, "../bin");
const dataDir = mkdtempSync(path.join(os.tmpdir(), "zq-reports-"));
const tmux = new Tmux(`zq-test-reports-${process.pid}`, dataDir);

// Stand-ins for real agents. Each is only a settings entry, as a real agent is.
const AGENTS: Record<string, AgentSetting> = {
  // Knows its ID from the tool and has a hooks file, like Claude Code.
  hooked: {
    name: "Hooked",
    start: "sleep 60 # {id} {hooks}",
    idFrom: "tool",
    process: "sleep",
    hooks: { onStop: "{report} turn-ended -" },
  },
  // No hooks at all: it reports by itself, then exits with a code.
  plain: {
    name: "Plain",
    start: `"$ZQ_REPORT" blocked 'Which port?'; sleep 1; sh -c 'exit 3'`,
    idFrom: "report",
  },
};

let store: Store;
let sessions: Sessions;
let server: Server;
let port: number;
let projectId: number;

async function start() {
  store = new Store(dataDir);
  sessions = new Sessions({ store, tmux, agents: AGENTS, dataDir, binDir });
  server = createApp({
    store,
    sessions,
    dispatcher: new Dispatcher({
      store,
      sessions,
      dataDir,
    }),
    tmux,
    token: TOKEN,
    webDir: dataDir,
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  port = (server.address() as AddressInfo).port;
  // As main.ts does: the report command finds the server through this file.
  writeFileSync(path.join(dataDir, "port"), String(port));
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

async function newSession(agent: string) {
  const id = (
    await api("POST", `/api/projects/${projectId}/sessions`, { agent })
  ).body.id as number;
  // A real agent reports only when it runs. So wait until the stand-in is in front, before
  // the test sends reports in its name: with the shell in front, the tool reads "exited".
  for (let i = 0; agent === "hooked" && i < 100; i++) {
    if ((await shown(id)).front === "sleep") break;
    await new Promise((r) => setTimeout(r, 50));
  }
  return id;
}
const row = (id: number) => store.listSessions().find((r) => r.id === id)!;
const shown = async (id: number) =>
  ((await api("GET", "/api/sessions")).body as Session[]).find(
    (s) => s.id === id,
  )!;

// A report as the report command sends it.
async function report(
  id: number,
  secret: string,
  event: string,
  body = "",
  agent = "",
) {
  const response = await fetch(
    `http://127.0.0.1:${port}/api/report?session=${id}&event=${event}&agent=${agent}`,
    { method: "POST", headers: { authorization: `Bearer ${secret}` }, body },
  );
  return response.status;
}
const hookInput = (sessionId: string, extra = {}) =>
  JSON.stringify({ session_id: sessionId, cwd: "/x", ...extra });

async function until(id: number, status: string) {
  for (let i = 0; i < 100; i++) {
    if ((await shown(id)).status === status) return shown(id);
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(
    `session ${id} is "${(await shown(id)).status}", not "${status}"`,
  );
}

// The secret allows reports for its own session only.
test("a report needs the secret of its own session", async () => {
  const first = await newSession("hooked");
  const second = await newSession("hooked");
  assert.equal(await report(first, "wrong", "working"), 401);
  assert.equal(await report(first, "", "working"), 401);
  assert.equal(await report(first, TOKEN, "working"), 401);
  assert.equal(await report(first, row(second).reportSecret!, "working"), 401);
  assert.equal((await shown(first)).status, "starting");

  assert.equal(await report(first, row(first).reportSecret!, "working"), 204);
  assert.equal((await shown(first)).status, "working");
  assert.equal(await report(first, row(first).reportSecret!, "nonsense"), 400);
  await api("DELETE", `/api/sessions/${second}`);
  await api("DELETE", `/api/sessions/${first}`);
});

test("the page never receives a report secret or an agent session ID", async () => {
  const id = await newSession("hooked");
  const created = await api("POST", `/api/projects/${projectId}/sessions`, {
    agent: "hooked",
  });
  const text =
    JSON.stringify((await api("GET", "/api/sessions")).body) +
    JSON.stringify(created.body);
  for (const r of store.listSessions()) {
    assert.ok(!text.includes(r.reportSecret!));
    assert.ok(!text.includes(r.agentSessionId!));
  }
  await api("DELETE", `/api/sessions/${created.body.id}`);
  await api("DELETE", `/api/sessions/${id}`);
});

// Covers the live-tested hook behaviors of Claude Code 2.1.332.
test("hook reports change the status only for the session's own agent", async () => {
  const id = await newSession("hooked");
  const secret = row(id).reportSecret!;
  const agentId = row(id).agentSessionId!;
  assert.match(agentId, /^[0-9a-f-]{36}$/, "the tool chose the first ID");

  await report(id, secret, "started", hookInput(agentId));
  assert.equal((await shown(id)).status, "idle");
  await report(id, secret, "working", hookInput(agentId));
  assert.equal((await shown(id)).status, "working");

  // A subagent that ends its turn says nothing about the session.
  await report(
    id,
    secret,
    "turn-ended",
    hookInput(agentId, { agent_id: "a1" }),
  );
  assert.equal((await shown(id)).status, "working");
  // Another agent run that somehow reports with this session's secret.
  await report(id, secret, "turn-ended", hookInput("some-other-run"));
  assert.equal((await shown(id)).status, "working");

  await report(id, secret, "permission", hookInput(agentId));
  assert.equal((await shown(id)).status, "permission");
  await report(id, secret, "turn-ended", hookInput(agentId));
  assert.equal((await shown(id)).status, "idle");

  // After /clear the agent has a new ID. A resume must use it, and the old ID is dead.
  await report(id, secret, "started", hookInput("after-clear"));
  assert.equal(row(id).agentSessionId, "after-clear");
  await report(id, secret, "working", hookInput(agentId));
  assert.equal((await shown(id)).status, "idle");
  await report(id, secret, "working", hookInput("after-clear"));
  assert.equal((await shown(id)).status, "working");
  await api("DELETE", `/api/sessions/${id}`);
});

// Hooks in the agent's own settings file report for an agent that the user starts by hand.
test("an agent started by hand in a shell session becomes that session's agent", async () => {
  const id = (await api("POST", `/api/projects/${projectId}/sessions`, {})).body
    .id as number;
  assert.equal(row(id).agent, null);
  await tmux.type(
    `zq-${id}`,
    `printf '{"session_id":"by-hand"}' | ZQ_AGENT=hooked "$ZQ_REPORT" started -; sleep 30`,
  );
  await until(id, "idle");
  assert.equal(row(id).agent, "hooked");
  assert.equal(row(id).agentSessionId, "by-hand", "a restore resumes this ID");
  // The exit is seen as for any agent session.
  await tmux.type(`zq-${id}`, "\x03");
  await until(id, "exited");
  await api("DELETE", `/api/sessions/${id}`);
});

test("without a report, a known agent in front of a shell session is detected while keeping its name", async () => {
  const id = (await api("POST", `/api/projects/${projectId}/sessions`, {})).body
    .id as number;
  await tmux.type(`zq-${id}`, "sleep 30");
  assert.equal((await shown(id)).name, "Shell");
  for (let i = 0; i < 100 && (await shown(id)).activeAgent !== "hooked"; i++)
    await new Promise((r) => setTimeout(r, 50));
  assert.equal((await shown(id)).name, "Shell");
  assert.equal((await shown(id)).activeAgent, "hooked");
  assert.equal((await shown(id)).status, null, "no report, so no status");
  await api("DELETE", `/api/sessions/${id}`);
});

test("a report that names another agent does not change a session whose agent runs", async () => {
  const id = await newSession("hooked");
  const secret = row(id).reportSecret!;
  await report(
    id,
    secret,
    "started",
    hookInput(row(id).agentSessionId!),
    "plain",
  );
  assert.equal(row(id).agent, "hooked");
  await api("DELETE", `/api/sessions/${id}`);
});

// Hooks in the agent's own settings file can run where they say nothing true about the session.
test("the report command is silent in a nested agent and in an agent process without a terminal", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "zq-nested-"));
  const agent = path.join(dir, "fakeagent");
  symlinkSync("/bin/sh", agent);
  const env = {
    PATH: process.env.PATH,
    ZQ_SESSION: "1",
    ZQ_REPORT_SECRET: "s",
    ZQ_DATA_DIR: dir,
    ZQ_REPORT: path.join(binDir, "zq-report"),
    ZQ_AGENT_PROGRAM: "fakeagent",
    AGENT: agent,
  };
  const saved = () =>
    existsSync(path.join(dir, "reports"))
      ? readdirSync(path.join(dir, "reports")).length
      : 0;
  // Runs the stand-in agent with a terminal of its own, as an agent in a session has.
  const inTerminal = (script: string) =>
    execFileSync(
      "python3",
      ["-c", "import pty,sys; pty.spawn(sys.argv[1:])", agent, "-c", script],
      { env, stdio: "ignore" },
    );
  // "; true" keeps each shell alive as a parent; without it, sh replaces itself.
  inTerminal(`"$AGENT" -c '"$ZQ_REPORT" working x; true'; true`);
  assert.equal(saved(), 0, "two agents above the report: nested");
  inTerminal(`"$ZQ_REPORT" working x; true`);
  assert.equal(saved(), 1, "one agent with a terminal: the session's own");
  // As a background process that the agent's windows share: no terminal.
  execFileSync(
    "python3",
    [
      "-c",
      "import os,sys\nif os.fork(): os._exit(0)\nos.setsid()\nos.execv(sys.argv[1], sys.argv[1:])",
      agent,
      "-c",
      `"$ZQ_REPORT" working x; touch "$ZQ_DATA_DIR/finished"`,
    ],
    { env, stdio: "ignore" },
  );
  for (let i = 0; i < 100 && !existsSync(path.join(dir, "finished")); i++)
    execFileSync("sleep", ["0.05"]);
  assert.ok(existsSync(path.join(dir, "finished")));
  assert.equal(
    saved(),
    1,
    "an agent process without a terminal does not report",
  );
});

test("the end of a turn does not hide the agent's own 'done' or 'blocked'", async () => {
  const id = await newSession("hooked");
  const secret = row(id).reportSecret!;
  const agentId = row(id).agentSessionId!;
  await report(id, secret, "blocked", "Which database?");
  await report(id, secret, "turn-ended", hookInput(agentId));
  const session = await shown(id);
  assert.equal(session.status, "blocked");
  assert.equal(session.statusText, "Which database?");
  // The tool call that sent the report ends with a "working" event, live within a second.
  await report(
    id,
    secret,
    "working",
    hookInput(agentId, { hook_event_name: "PostToolUse" }),
  );
  assert.equal((await shown(id)).status, "blocked");
  // The next prompt starts new work.
  await report(
    id,
    secret,
    "working",
    hookInput(agentId, { hook_event_name: "UserPromptSubmit" }),
  );
  assert.equal((await shown(id)).status, "working");
  await api("DELETE", `/api/sessions/${id}`);
});

test("an agent session gets a hooks file that names the report command", async () => {
  const id = await newSession("hooked");
  const hooks = readFileSync(
    path.join(dataDir, "sessions", String(id), "hooks.json"),
    "utf8",
  );
  assert.ok(hooks.includes(`${path.join(binDir, "zq-report")} turn-ended -`));
  await api("DELETE", `/api/sessions/${id}`);
});

// With no hooks at all, the agent's own report and its exit still arrive.
test("an agent with no hooks reports by itself, and its exit code arrives", async () => {
  const id = await newSession("plain");
  const blocked = await until(id, "blocked");
  assert.equal(blocked.statusText, "Which port?");
  // "exited" can show first without the code: the shell is in front for a moment before the
  // exit report arrives.
  let exited = await until(id, "exited");
  for (let i = 0; i < 100 && exited.statusText !== "3"; i++) {
    await new Promise((r) => setTimeout(r, 50));
    exited = await shown(id);
  }
  assert.equal(exited.statusText, "3");
  // The shell stays after the agent.
  assert.match(exited.front, /sh$/);
  await api("DELETE", `/api/sessions/${id}`);
});

// Build step 4 "done when": a report sent while the server is down arrives after it starts.
test("a report sent while the server is down arrives after the start", async () => {
  const id = await newSession("hooked");
  const env = {
    PATH: process.env.PATH,
    ZQ_SESSION: String(id),
    ZQ_REPORT_SECRET: row(id).reportSecret!,
    ZQ_DATA_DIR: dataDir,
  };
  stop();
  execFileSync(path.join(binDir, "zq-report"), ["blocked", "Is 5432 free?"], {
    env,
  });
  assert.equal(readdirSync(path.join(dataDir, "reports")).length, 1);

  await start();
  sessions.readSavedReports();
  const session = await shown(id);
  assert.equal(session.status, "blocked");
  assert.equal(session.statusText, "Is 5432 free?");
  assert.equal(readdirSync(path.join(dataDir, "reports")).length, 0);
  await api("DELETE", `/api/sessions/${id}`);
});
