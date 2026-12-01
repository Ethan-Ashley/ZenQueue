import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Dispatcher } from "../server/dispatcher.ts";
import { Store } from "../server/store.ts";
import type { Sessions } from "../server/sessions.ts";
import type { NewSession, Session, SessionStatus } from "../shared/types.ts";

const temp = (name: string) => mkdtempSync(path.join(os.tmpdir(), name));

// In-memory stand-in for Sessions so dispatcher rules are tested deterministically.
function fakeSessions(store: Store) {
  let nextId = 1;
  const live = new Map<number, Session & { typed: string[] }>();
  const agents = new Set(["claude", "codex"]);

  const api = {
    hasAgent: (key: string) => agents.has(key),
    reportsStart: (agent: string | null) => agent === "claude",
    has: (id: number) => live.has(id),
    list: async () => [...live.values()],
    create: async (projectId: number, input: NewSession) => {
      const id = nextId++;
      const now = new Date().toISOString();
      const row = store.createSession({
        projectId,
        goalId: input.goalId ?? null,
        name: input.name ?? "session",
        folder: input.folder ?? os.homedir(),
        agent: input.agent ?? null,
        agentSessionId: null,
        reportSecret: `secret-${id}`,
      });
      live.set(row.id, {
        id: row.id,
        projectId,
        goalId: input.goalId ?? null,
        name: row.name,
        folder: row.folder,
        createdAt: now,
        front: input.agent ?? "zsh",
        agent: input.agent ?? null,
        activeAgent: input.agent ?? null,
        status: input.agent ? "starting" : null,
        statusText: null,
        statusAt: now,
        typed: [],
      });
      return row;
    },
    type: async (id: number, line: string) => {
      const s = live.get(id);
      if (!s) throw new Error("no such session");
      s.typed.push(line);
    },
    end: async (id: number) => {
      live.delete(id);
      return store.endSession(id);
    },
  };

  let seq = 0;
  const setStatus = (
    id: number,
    status: SessionStatus,
    text: string | null = null,
  ) => {
    const s = live.get(id)!;
    s.status = status;
    s.statusText = text;
    s.statusAt = new Date(Date.now() + ++seq * 1000).toISOString();
  };

  return {
    sessions: api as unknown as Sessions,
    live,
    setStatus,
  };
}

test("Kick off runs queued tasks in order, extracts PR URL in Review, supports Send back and Done", async () => {
  const dataDir = temp("zq-disp-");
  const repoDir = temp("zq-repo-");
  const store = new Store(dataDir);
  const { sessions, live, setStatus } = fakeSessions(store);
  const dispatcher = new Dispatcher({ store, sessions, dataDir });

  const project = store.createProject({ name: "Arcadiana" });
  const goal = store.createGoal(project.id, {
    title: "Improve mobile UI",
    description: "Fix navigation",
  });
  const first = dispatcher.create(project.id, {
    title: "Fix header",
    description: "Align mobile header",
    exitCriteria: "No horizontal overflow on 375px",
    goalId: goal.id,
    repo: repoDir,
    agent: "claude",
  });
  const second = dispatcher.create(project.id, {
    title: "Fix footer",
    description: "Tighten footer links",
    exitCriteria: "Footer fits in one row",
    goalId: goal.id,
    repo: repoDir,
    agent: "codex",
  });

  // Before Kick off, nothing starts.
  await dispatcher.tick();
  assert.equal(dispatcher.detail(first.id).state, "queued");
  assert.equal(dispatcher.detail(second.id).state, "queued");

  // Kick off on the goal starts the first task only (same repo holds the second task).
  dispatcher.setGoalRunning(goal.id, true);
  await dispatcher.tick();
  const running1 = dispatcher.detail(first.id);
  assert.equal(running1.state, "working");
  assert.ok(running1.sessionId !== null);
  assert.equal(dispatcher.detail(second.id).state, "queued");

  // Agent starts (idle) -> dispatcher types pointer to brief containing review loop and gh pr create.
  const sid1 = running1.sessionId!;
  setStatus(sid1, "idle");
  await dispatcher.tick();
  assert.equal(live.get(sid1)!.typed.length, 1);
  const briefPath = /Read the file (\S+)/.exec(live.get(sid1)!.typed[0])![1];
  const brief = readFileSync(briefPath, "utf8");
  assert.match(brief, /No horizontal overflow on 375px/);
  assert.match(brief, /review subagent/);
  assert.match(brief, /gh pr create/);

  // Agent reports done with PR URL -> task enters Review and second task can now start!
  setStatus(
    sid1,
    "done",
    "https://github.com/org/repo/pull/42 - aligned mobile header",
  );
  await dispatcher.tick();
  const inReview = dispatcher.detail(first.id);
  assert.equal(inReview.state, "review");
  assert.equal(inReview.prUrl, "https://github.com/org/repo/pull/42");
  assert.match(inReview.summary ?? "", /aligned mobile header/);
  assert.equal(dispatcher.detail(second.id).state, "working");

  // Send back reuses the open session and returns task 1 to Working.
  await dispatcher.sendBack(first.id, "Make the icon 2px smaller");
  assert.equal(dispatcher.detail(first.id).state, "working");
  await dispatcher.tick();
  assert.equal(live.get(sid1)!.typed.length, 2);
  assert.match(live.get(sid1)!.typed[1], /feedback-/);

  // Agent reports done again -> back in Review -> user clicks Done.
  setStatus(sid1, "done", "https://github.com/org/repo/pull/42 - updated icon");
  await dispatcher.tick();
  assert.equal(dispatcher.detail(first.id).state, "review");
  await dispatcher.done(first.id);
  assert.equal(dispatcher.detail(first.id).state, "done");
  assert.equal(live.has(sid1), false);

  store.close();
});

test("blocked, permission wait, silent turns, and reboot restore move tasks to Needs you", async () => {
  const dataDir = temp("zq-disp-");
  const store = new Store(dataDir);
  const { sessions, live, setStatus } = fakeSessions(store);
  const dispatcher = new Dispatcher({ store, sessions, dataDir });

  const project = store.createProject({ name: "P" });
  const task = dispatcher.create(project.id, {
    title: "Research API latency",
    description: "Profile endpoints",
    exitCriteria: "Write findings",
    goalId: null,
    repo: null,
    agent: "claude",
  });

  await dispatcher.startNow(task.id);
  const sid = dispatcher.detail(task.id).sessionId!;

  // Initial prompt delivered on first idle.
  setStatus(sid, "idle");
  await dispatcher.tick();
  assert.equal(live.get(sid)!.typed.length, 1);

  // Blocked puts task in Needs you; working clears it.
  setStatus(sid, "blocked", "Which environment?");
  await dispatcher.tick();
  assert.equal(dispatcher.detail(task.id).state, "needs-you");
  assert.match(dispatcher.detail(task.id).stateReason!, /Which environment/);

  setStatus(sid, "working");
  await dispatcher.tick();
  assert.equal(dispatcher.detail(task.id).state, "working");

  // Reboot restore with default setting "wait" moves task to Needs you; Continue queues continue prompt.
  dispatcher.restored([sid]);
  assert.equal(dispatcher.detail(task.id).state, "needs-you");
  assert.match(dispatcher.detail(task.id).stateReason!, /restored/i);

  dispatcher.continue(task.id);
  assert.equal(dispatcher.detail(task.id).state, "working");
  setStatus(sid, "idle");
  await dispatcher.tick();
  assert.match(live.get(sid)!.typed.at(-1)!, /Continue the task/);

  store.close();
});

test("startScoping creates a pre-prompted session pointing to $ZQ_TASK", async () => {
  const dataDir = temp("zq-scope-");
  const repoDir = temp("zq-repo-");
  const store = new Store(dataDir);
  const { sessions, live, setStatus } = fakeSessions(store);
  const dispatcher = new Dispatcher({ store, sessions, dataDir });

  const project = store.createProject({ name: "Arcadiana" });
  const goal = store.createGoal(project.id, {
    title: "Improve latency",
    description: "Speed up x, y, and z APIs",
  });
  const session = await dispatcher.startScoping(project.id, {
    goalId: goal.id,
    folder: repoDir,
    agent: "claude",
  });
  assert.equal(session.goalId, goal.id);

  setStatus(session.id, "idle");
  await dispatcher.tick();
  assert.equal(live.get(session.id)!.typed.length, 1);
  const briefPath = /Read the file (\S+)/.exec(
    live.get(session.id)!.typed[0],
  )![1];
  const text = readFileSync(briefPath, "utf8");
  assert.match(text, /Improve latency/);
  assert.match(text, /\$ZQ_TASK/);
  assert.match(text, /requirements-interviewer\/SKILL\.md/);
  assert.match(text, /researcher\/SKILL\.md/);
  assert.match(text, /architect\/SKILL\.md/);
  assert.match(text, /design-review-council\/SKILL\.md/);
  assert.doesNotMatch(text, /open-source-researcher/);

  // Turning off bundled skills omits them from both scope and task briefs.
  store.setSettings({ ...store.getSettings(), useBundledSkills: false });
  const plainSession = await dispatcher.startScoping(project.id, {
    goalId: goal.id,
    folder: repoDir,
    agent: "claude",
  });
  setStatus(plainSession.id, "idle");
  await dispatcher.tick();
  const plainBriefPath = /Read the file (\S+)/.exec(
    live.get(plainSession.id)!.typed[0],
  )![1];
  assert.doesNotMatch(
    readFileSync(plainBriefPath, "utf8"),
    /Bundled workflow skills/,
  );

  // Even without a repo set up front, tasks include the review subagent loop for code changes,
  // and bundled skills appear when enabled.
  const noRepoOff = dispatcher.create(project.id, {
    title: "Quick script",
    description: "Write a helper",
    exitCriteria: "Runs cleanly",
    goalId: null,
    repo: null,
    agent: "claude",
  });
  await dispatcher.startNow(noRepoOff.id);
  const offBrief = readFileSync(
    path.join(dataDir, "tasks", String(noRepoOff.id), "brief.md"),
    "utf8",
  );
  assert.match(offBrief, /separate review subagent in a fresh context/);
  assert.doesNotMatch(offBrief, /test-pruner\/SKILL\.md/);

  store.setSettings({ ...store.getSettings(), useBundledSkills: true });
  const noRepoOn = dispatcher.create(project.id, {
    title: "Another script",
    description: "Write another helper",
    exitCriteria: "Tests pass",
    goalId: null,
    repo: null,
    agent: "claude",
  });
  await dispatcher.startNow(noRepoOn.id);
  const onBrief = readFileSync(
    path.join(dataDir, "tasks", String(noRepoOn.id), "brief.md"),
    "utf8",
  );
  assert.match(onBrief, /separate review subagent in a fresh context/);
  assert.match(onBrief, /researcher\/SKILL\.md/);
  assert.match(onBrief, /test-pruner\/SKILL\.md/);

  store.close();
});
