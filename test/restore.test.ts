import { after, test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentSetting } from "../server/agents.ts";
import { Sessions, tmuxName } from "../server/sessions.ts";
import { Store } from "../server/store.ts";
import { Tmux } from "../server/tmux.ts";

const binDir = path.resolve(import.meta.dirname, "../bin");
const temp = (name: string) =>
  realpathSync(mkdtempSync(path.join(os.tmpdir(), name)));

// A stand-in agent. It writes how it was started into agent.log in its folder, reports
// "started" as a hook does, and stays in front. With a file named "fail-once" or "fail-always"
// in its folder, it exits without a report, as a failed resume does.
const agentScript = path.join(temp("zq-agent-"), "agent.sh");
writeFileSync(
  agentScript,
  `echo "$1 $2" >> agent.log
if [ -e fail-always ]; then exit 1; fi
if [ -e fail-once ]; then rm fail-once; exit 1; fi
printf '{"session_id":"%s"}' "$2" | "$ZQ_REPORT" started -
sleep 600
`,
);
const AGENTS: Record<string, AgentSetting> = {
  resumable: {
    name: "Resumable",
    start: `sh ${agentScript} start {id}`,
    resume: `sh ${agentScript} resume {id}`,
    idFrom: "tool",
    hooks: {},
  },
  startOnly: {
    name: "Start only",
    start: `sh ${agentScript} start {id}`,
    idFrom: "tool",
    hooks: {},
  },
};

// One "box": a data folder and a tmux server. boot() is the server start after a reboot.
function box() {
  const dataDir = temp("zq-restore-");
  const tmux = new Tmux(
    `zq-test-restore-${process.pid}-${boxes.length}`,
    dataDir,
  );
  const state = {
    dataDir,
    tmux,
    store: null as unknown as Store,
    sessions: null as unknown as Sessions,
  };
  const boot = async () => {
    state.store = new Store(dataDir);
    state.sessions = new Sessions({
      store: state.store,
      tmux,
      agents: AGENTS,
      dataDir,
      binDir,
      startLimitMs: 1500,
    });
    state.sessions.readSavedReports();
    await state.sessions.restore();
  };
  const reboot = async () => {
    state.store.close();
    await tmux.endAll();
    assert.equal(await tmux.list(), null, "tmux is gone, as after a reboot");
    await boot();
  };
  boxes.push(state);
  return { state, boot, reboot };
}
const boxes: { tmux: Tmux; store: Store; sessions: Sessions }[] = [];
after(async () => {
  for (const b of boxes) {
    b.store.close();
    await b.tmux.endAll();
  }
});

async function until(what: string, test: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 160; i++) {
    // No web server runs in these tests, so every report is saved to a file. Reading the
    // files here stands in for the server's report route.
    for (const b of boxes) b.sessions?.readSavedReports();
    if (await test()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`timed out: ${what}`);
}
const log = (folder: string) =>
  existsSync(path.join(folder, "agent.log"))
    ? readFileSync(path.join(folder, "agent.log"), "utf8").trim().split("\n")
    : [];

// After a reboot, all five sessions exist in their folders, and each
// agent with a resume command is resumed.
test("after a reboot, five sessions come back in their folders", async () => {
  const { state, boot, reboot } = box();
  await boot();
  // One folder per session, so that each agent.log belongs to one session.
  const folders = [1, 2, 3, 4, 5].map(() => temp("zq-folder-"));
  const project = state.store.createProject({ name: "P" });
  const create = (i: number, agent?: string) =>
    state.sessions.create(project.id, { folder: folders[i], agent });
  const shellA = await create(0);
  const shellB = await create(1);
  const resumable = await create(2, "resumable");
  const startOnly = await create(3, "startOnly");
  const exited = await create(4, "resumable");
  const status = (id: number) =>
    state.store.listSessions().find((r) => r.id === id)?.status;
  await until("the three agents start", () =>
    [resumable, startOnly, exited].every((s) => status(s.id) === "idle"),
  );
  // This agent ends before the reboot; its shell stays.
  await state.tmux.type(tmuxName(exited.id), "\x03");
  // Ctrl-C also stops the line that reports the exit. The session list sees the shell in front.
  await until(
    "one agent exits",
    async () =>
      (await state.sessions.list()).find((s) => s.id === exited.id)?.status ===
      "exited",
  );
  const before = (await state.sessions.list()).map((s) => [s.id, s.name]);
  assert.equal(before.length, 5);

  await reboot();

  const live = (await state.tmux.list())!.map((s) => s.name).sort();
  assert.deepEqual(
    live,
    [shellA, shellB, resumable, startOnly, exited].map((s) => tmuxName(s.id)),
  );
  assert.deepEqual(
    (await state.sessions.list()).map((s) => [s.id, s.name]),
    before,
  );
  // Each terminal is in its saved folder.
  for (const [i, session] of [shellA, shellB].entries()) {
    await state.tmux.type(tmuxName(session.id), "touch restored-here");
    await until("the shell is in its folder", () =>
      existsSync(path.join(folders[i], "restored-here")),
    );
  }

  await until("both running agents report again", () =>
    [resumable, startOnly].every((s) => status(s.id) === "idle"),
  );
  // With a resume command: the same conversation.
  assert.deepEqual(log(folders[2]), [
    `start ${resumable.agentSessionId}`,
    `resume ${resumable.agentSessionId}`,
  ]);
  // Without one: a new agent session in the same folder, under a new ID.
  const lines = log(folders[3]);
  assert.equal(lines.length, 2);
  assert.equal(lines[0], `start ${startOnly.agentSessionId}`);
  assert.match(lines[1], /^start [0-9a-f-]{36}$/);
  assert.notEqual(lines[1], lines[0]);
  // The agent that had exited is not started again.
  assert.deepEqual(log(folders[4]), [`start ${exited.agentSessionId}`]);
  assert.equal(status(exited.id), "exited");
});

test("a server restart alone restores nothing: tmux kept the sessions", async () => {
  const { state, boot } = box();
  await boot();
  const folder = temp("zq-folder-");
  const project = state.store.createProject({ name: "P" });
  const agent = await state.sessions.create(project.id, {
    folder,
    agent: "resumable",
  });
  await until("the agent starts", () => log(folder).length === 1);

  state.store.close();
  await boot();
  await new Promise((r) => setTimeout(r, 600));
  // A second start line typed into a running agent would be input for the agent.
  assert.deepEqual(log(folder), [`start ${agent.agentSessionId}`]);
  assert.equal((await state.tmux.list())!.length, 1);
});

// Section 3.3, step 2: no "started" report within the limit, one more try, then "needs you".
test("a resume that fails once is tried once more", async () => {
  const { state, boot, reboot } = box();
  await boot();
  const folder = temp("zq-folder-");
  const project = state.store.createProject({ name: "P" });
  const agent = await state.sessions.create(project.id, {
    folder,
    agent: "resumable",
  });
  const status = () => state.store.listSessions()[0].status;
  await until("the agent starts", () => status() === "idle");

  writeFileSync(path.join(folder, "fail-once"), "");
  await reboot();
  await until("the second try reports", () => status() === "idle");
  assert.deepEqual(log(folder).slice(1), [
    `resume ${agent.agentSessionId}`,
    `resume ${agent.agentSessionId}`,
  ]);
});

test("a resume that fails twice needs the user, with the reason, and is not tried again", async () => {
  const { state, boot, reboot } = box();
  await boot();
  const folder = temp("zq-folder-");
  const project = state.store.createProject({ name: "P" });
  await state.sessions.create(project.id, { folder, agent: "resumable" });
  const row = () => state.store.listSessions()[0];
  await until("the agent starts", () => row().status === "idle");

  writeFileSync(path.join(folder, "fail-always"), "");
  await reboot();
  await until("the restore gives up", () => row().status === "failed");
  assert.match(row().statusText!, /did not report a start/);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(log(folder).length, 3, "one start, then two resume tries");
  // The terminal is still there for the user.
  assert.equal((await state.tmux.list())!.length, 1);
});
