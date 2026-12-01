import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.ts";

const tempDir = () => mkdtempSync(path.join(os.tmpdir(), "zq-store-"));

test("a project survives a restart", () => {
  const dir = tempDir();
  const first = new Store(dir);
  first.createProject({ name: "Arcadiana" });
  first.close();

  const second = new Store(dir);
  const projects = second.listProjects();
  second.close();

  assert.equal(projects.length, 1);
  assert.equal(projects[0].name, "Arcadiana");
  assert.equal(projects[0].running, false);
});

test("a failed create leaves no partial project", () => {
  const store = new Store(tempDir());
  store.createProject({ name: "Kaja" });
  assert.throws(() => store.createProject({ name: "Kaja" }));
  const projects = store.listProjects();
  store.close();

  assert.equal(projects.length, 1);
  assert.equal(projects[0].name, "Kaja");
});

test("goals and queued tasks keep their order across restarts", () => {
  const dir = tempDir();
  const first = new Store(dir);
  const project = first.createProject({ name: "Arcadiana" });
  const goal = first.createGoal(project.id, {
    title: "Improve mobile UI",
    description: "Fix spacing and buttons",
  });
  const a = first.createTask(project.id, {
    title: "Audit pages",
    description: "Check every screen",
    exitCriteria: "List of issues written",
    goalId: goal.id,
    repo: null,
    agent: "claude",
  });
  const b = first.createTask(project.id, {
    title: "Fix header",
    description: "Align nav bar",
    exitCriteria: "Header aligns on 375px viewport",
    goalId: goal.id,
    repo: "/tmp",
    agent: "codex",
  });
  first.orderQueue([b, a]);
  first.close();

  const second = new Store(dir);
  const tasks = second.listTasks();
  const goals = second.listGoals();
  second.close();

  assert.equal(goals.length, 1);
  assert.equal(goals[0].title, "Improve mobile UI");
  assert.deepEqual(
    tasks.map((t) => [t.title, t.agent, t.state, t.exitCriteria]),
    [
      ["Fix header", "codex", "queued", "Header aligns on 375px viewport"],
      ["Audit pages", "claude", "queued", "List of issues written"],
    ],
  );
});

test("deleting a goal keeps its tasks and clears goalId", () => {
  const store = new Store(tempDir());
  const project = store.createProject({ name: "P" });
  const goal = store.createGoal(project.id, { title: "G", description: "" });
  const id = store.createTask(project.id, {
    title: "T",
    description: "",
    exitCriteria: "",
    goalId: goal.id,
    repo: null,
    agent: "claude",
  });
  assert.equal(store.deleteGoal(goal.id), true);
  assert.equal(store.listTasks().find((t) => t.id === id)?.goalId, null);
  store.close();
});

test("app settings survive a restart", () => {
  const dir = tempDir();
  const first = new Store(dir);
  assert.equal(first.getSettings().defaultAgent, "claude");
  assert.equal(first.getSettings().defaultFolder, os.homedir());
  assert.equal(first.getSettings().maxConcurrentTasks, 3);
  assert.equal(first.getSettings().maxTasksPerRepo, 1);
  assert.equal(first.getSettings().useBundledSkills, true);
  assert.equal(first.getSettings().preventSleep, "off");
  first.setSettings({
    defaultAgent: "codex",
    defaultFolder: dir,
    maxConcurrentTasks: 5,
    maxTasksPerRepo: 2,
    useBundledSkills: false,
    preventSleep: "working",
  });
  first.close();

  const second = new Store(dir);
  assert.deepEqual(second.getSettings(), {
    defaultAgent: "codex",
    defaultFolder: dir,
    maxConcurrentTasks: 5,
    maxTasksPerRepo: 2,
    useBundledSkills: false,
    preventSleep: "working",
  });
  second.close();
});

test("projects, goals, and tasks can be archived, unarchived, and deleted", () => {
  const store = new Store(tempDir());
  const project = store.createProject({ name: "P" });
  const goal = store.createGoal(project.id, { title: "G", description: "" });
  const taskId = store.createTask(project.id, {
    title: "T",
    description: "",
    exitCriteria: "",
    goalId: goal.id,
    repo: null,
    agent: "claude",
  });

  store.setProjectRunning(project.id, true);
  assert.equal(store.renameProject(project.id, "Renamed"), true);
  assert.equal(store.listProjects()[0].name, "Renamed");
  assert.equal(store.setProjectArchived(project.id, true), true);
  assert.equal(store.listProjects()[0].archived, true);
  assert.equal(store.listProjects()[0].running, false);
  assert.equal(store.setProjectArchived(project.id, false), true);
  assert.equal(store.listProjects()[0].archived, false);

  assert.equal(store.setGoalArchived(goal.id, true), true);
  assert.equal(store.listGoals()[0].archived, true);
  assert.equal(store.setGoalArchived(goal.id, false), true);
  assert.equal(store.listGoals()[0].archived, false);

  assert.equal(store.setTaskArchived(taskId, true), true);
  assert.equal(store.listTasks()[0].archived, true);
  assert.equal(store.setTaskArchived(taskId, false), true);
  assert.equal(store.listTasks()[0].archived, false);

  assert.equal(store.deleteTask(taskId), true);
  assert.equal(store.listTasks().length, 0);
  store.close();
});

test("a session can be renamed and survives a restart", () => {
  const dir = tempDir();
  const first = new Store(dir);
  const project = first.createProject({ name: "P" });
  const session = first.createSession({
    projectId: project.id,
    name: "shell",
    folder: dir,
    agent: null,
    agentSessionId: null,
    reportSecret: "sec",
  });
  assert.equal(first.renameSession(session.id, "dev server"), true);
  first.close();

  const second = new Store(dir);
  assert.equal(second.listSessions()[0].name, "dev server");
  second.close();
});
