import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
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

const binDir = path.resolve(import.meta.dirname, "../bin");
const AGENTS: Record<string, AgentSetting> = {
  claude: { name: "Claude Code", start: "true", idFrom: "tool" },
  codex: { name: "Codex", start: "true", idFrom: "report" },
};

const TOKEN = "test-token";
const webDir = mkdtempSync(path.join(os.tmpdir(), "zq-web-"));
writeFileSync(path.join(webDir, "index.html"), "<title>page</title>");
let server: Server;
let port: number;
let store: Store;

before(async () => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "zq-http-"));
  store = new Store(dataDir);
  const tmux = new Tmux(`zq-test-http-${process.pid}`, dataDir);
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
    webDir,
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  port = (server.address() as AddressInfo).port;
});
after(() => {
  server.close();
  store.close();
});

interface Reply {
  status: number;
  body: string;
}

function call(
  method: string,
  pathname: string,
  headers: Record<string, string> = {},
  body?: unknown,
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, method, path: pathname, headers },
      (res) => {
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, body: text }),
        );
      },
    );
    req.on("error", reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}
const auth = { authorization: `Bearer ${TOKEN}` };
const json = { ...auth, "content-type": "application/json" };

test("the API refuses a call with no token or a wrong token", async () => {
  assert.equal((await call("GET", "/api/projects")).status, 401);
  assert.equal(
    (await call("GET", "/api/projects", { authorization: "Bearer wrong" }))
      .status,
    401,
  );
  assert.equal((await call("GET", "/api/projects", auth)).status, 200);
});

test("a request from another web origin is refused, with or without the token", async () => {
  const evil = { ...json, origin: "https://evil.example" };
  assert.equal(
    (await call("POST", "/api/projects", evil, { name: "X" })).status,
    403,
  );
  assert.equal(
    (
      await call("GET", "/api/projects", {
        ...auth,
        origin: "https://evil.example",
      })
    ).status,
    403,
  );
  assert.equal(
    (await call("GET", "/", { origin: "https://evil.example" })).status,
    403,
  );
});

test("a request that names another host is refused (DNS rebinding)", async () => {
  assert.equal(
    (await call("GET", "/api/projects", { ...auth, host: "evil.example" }))
      .status,
    403,
  );
});

test("a local origin on another port is accepted", async () => {
  const tunnelled = {
    ...auth,
    origin: "http://localhost:9999",
    host: "localhost:9999",
  };
  assert.equal((await call("GET", "/api/projects", tunnelled)).status, 200);
});

test("a project is created, listed, and deleted", async () => {
  const created = await call("POST", "/api/projects", json, {
    name: " Arcadiana ",
  });
  assert.equal(created.status, 201);
  const project = JSON.parse(created.body);
  assert.equal(project.name, "Arcadiana");

  const listed = JSON.parse((await call("GET", "/api/projects", auth)).body);
  assert.deepEqual(
    listed.map((p: { name: string }) => p.name),
    ["Arcadiana"],
  );

  assert.equal(
    (await call("PUT", `/api/projects/${project.id}`, json, { name: "Renamed" }))
      .status,
    204,
  );
  assert.equal(
    JSON.parse((await call("GET", "/api/projects", auth)).body)[0].name,
    "Renamed",
  );
  assert.equal(
    (await call("POST", "/api/projects", json, { name: "Renamed" })).status,
    409,
  );
  assert.equal(
    (await call("DELETE", `/api/projects/${project.id}`, auth)).status,
    204,
  );
  assert.equal(
    (await call("DELETE", `/api/projects/${project.id}`, auth)).status,
    404,
  );
});

test("a project requires a non-empty name", async () => {
  for (const body of [{}, { name: "" }, { name: "   " }]) {
    assert.equal(
      (await call("POST", "/api/projects", json, body)).status,
      400,
    );
  }
  assert.equal(store.listProjects().length, 0);
});

test("the page is served without a token, and paths outside the web folder are not", async () => {
  const page = await call("GET", "/");
  assert.equal(page.status, 200);
  assert.match(page.body, /<title>page/);
  assert.equal((await call("GET", "/../store.ts")).status, 404);
  assert.equal((await call("GET", "/%2e%2e/%2e%2e/etc/passwd")).status, 404);
});

test("settings can be read, validated, and saved", async () => {
  const initial = await call("GET", "/api/settings", auth);
  assert.equal(initial.status, 200);
  assert.equal(JSON.parse(initial.body).defaultAgent, "claude");

  assert.equal(
    (
      await call("PUT", "/api/settings", json, {
        defaultAgent: "unknown",
        defaultFolder: webDir,
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await call("PUT", "/api/settings", json, {
        defaultAgent: "codex",
        defaultFolder: "relative/path",
      })
    ).status,
    400,
  );

  const saved = await call("PUT", "/api/settings", json, {
    defaultAgent: "codex",
    defaultFolder: webDir,
    maxConcurrentTasks: 4,
    maxTasksPerRepo: 2,
    useBundledSkills: false,
    preventSleep: "always",
  });
  assert.equal(saved.status, 200);
  assert.deepEqual(JSON.parse(saved.body), {
    defaultAgent: "codex",
    defaultFolder: webDir,
    maxConcurrentTasks: 4,
    maxTasksPerRepo: 2,
    useBundledSkills: false,
    preventSleep: "always",
  });
  assert.equal(
    (
      await call("PUT", "/api/settings", json, {
        defaultAgent: "codex",
        defaultFolder: webDir,
        maxConcurrentTasks: 0,
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await call("PUT", "/api/settings", json, {
        defaultAgent: "codex",
        defaultFolder: webDir,
        useBundledSkills: "yes",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await call("PUT", "/api/settings", json, {
        defaultAgent: "codex",
        defaultFolder: webDir,
        preventSleep: "sometimes",
      })
    ).status,
    400,
  );
});

test("folders endpoint lists visible subdirectories starting from the default directory", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "zq-browse-"));
  mkdirSync(path.join(dir, "beta"));
  mkdirSync(path.join(dir, "alpha"));
  mkdirSync(path.join(dir, ".hidden"));
  writeFileSync(path.join(dir, "file.txt"), "hi");

  await call("PUT", "/api/settings", json, {
    defaultAgent: "claude",
    defaultFolder: dir,
  });

  const res = await call("GET", "/api/folders", auth);
  assert.equal(res.status, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.path, dir);
  assert.equal(body.parent, path.dirname(dir));
  assert.deepEqual(
    body.dirs.map((d: { name: string }) => d.name),
    ["alpha", "beta"],
  );
  assert.equal(
    (await call("GET", `/api/folders?path=${encodeURIComponent(path.join(dir, "missing"))}`, auth)).status,
    400,
  );
});
