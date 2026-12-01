import {
  existsSync,
  mkdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Sessions } from "./sessions.ts";
import type { Store, TaskRow } from "./store.ts";
import type { Session, Task, TaskDetail, TaskInput } from "../shared/types.ts";

const DEFAULT_SKILLS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../skills",
);

/** A request that the rules refuse. The message is for the user. */
export class Refused extends Error {}

export interface DispatcherSettings {
  /** Max tasks working at once across different repos. */
  cap: number;
  /** Whether a restored task waits for one click or continues automatically. */
  restore: "wait" | "continue";
  /** Time limit with no report before a working task goes to Needs you. */
  limitMinutes: number;
  /** How long an agent with a start hook has to report started. */
  startLimitSeconds: number;
}

export const DEFAULT_SETTINGS: DispatcherSettings = {
  cap: 3,
  restore: "wait",
  limitMinutes: 30,
  startLimitSeconds: 60,
};

const RESTORED = "Restored after a restart, not continued";
const NO_START =
  "Agent did not report a start; open its terminal, it may ask a question";
const CONTINUE = "Continue the task from where you stopped.";
const REPORT = `Your turn ended without a report. If the task is complete, run: "$ZQ_REPORT" done "<PR URL or short summary>". If you need an answer from the user, run: "$ZQ_REPORT" blocked "<your question>".`;

const URL_PATTERN = /https?:\/\/\S+/;

export interface DispatcherOptions {
  store: Store;
  sessions: Sessions;
  dataDir: string;
  skillsDir?: string;
  settings?: Partial<DispatcherSettings>;
}

/**
 * Plain code that runs queued tasks in Claude Code or Codex sessions.
 * Only this class writes task states.
 */
export class Dispatcher {
  #store: Store;
  #sessions: Sessions;
  #dataDir: string;
  #skillsDir: string;
  #settings: DispatcherSettings;
  #busy = false;
  // Starter prompts for scoping sessions opened from the UI, cleared once typed.
  #scopingPrompts = new Map<number, { line: string; createdAt: number }>();

  constructor(options: DispatcherOptions) {
    this.#store = options.store;
    this.#sessions = options.sessions;
    this.#dataDir = options.dataDir;
    this.#skillsDir = options.skillsDir ?? DEFAULT_SKILLS_DIR;
    this.#settings = { ...DEFAULT_SETTINGS, ...options.settings };
  }

  #skill(name: string): string | null {
    const file = path.join(this.#skillsDir, name, "SKILL.md");
    return existsSync(file) ? file : null;
  }

  #scopeSkillsSection(enabled: boolean): string {
    if (!enabled) return "";
    const entries = [
      [
        "requirements-interviewer",
        "start here to interview the user in 1–2 short rounds and lock down a tight v1 scope before proposing tasks.",
      ],
      [
        "researcher",
        "use whenever you need evidence-backed research on tools, APIs, libraries, or existing approaches before making design choices.",
      ],
      [
        "architect",
        "use only for larger features or new systems to turn scoped requirements into components, decisions, and a build order.",
      ],
      [
        "design-review-council",
        "use to stress-test a non-trivial architecture doc before breaking it into tasks.",
      ],
    ]
      .map(([name, note]) => {
        const file = this.#skill(name);
        return file ? `- **${name}** (\`${file}\`): ${note}` : null;
      })
      .filter((line): line is string => line !== null);
    if (!entries.length) return "";
    return (
      `## Bundled workflow skills\n\n` +
      `Read and follow these bundled skill guides as appropriate for this goal:\n` +
      `${entries.join("\n")}\n\n`
    );
  }

  #taskSkillsSection(enabled: boolean): string {
    if (!enabled) return "";
    const entries = [
      [
        "researcher",
        "if the task involves research, comparisons, or factual claims—back every verified assertion with primary-source proof.",
      ],
      [
        "test-pruner",
        "if you added or expanded tests, read and follow this skill to prune redundant or low-value tests before final review.",
      ],
      [
        "architect",
        "if the task produces an architecture document.",
      ],
      [
        "design-review-council",
        "if the task reviews an architecture document.",
      ],
    ]
      .map(([name, note]) => {
        const file = this.#skill(name);
        return file ? `- **${name}** (\`${file}\`): ${note}` : null;
      })
      .filter((line): line is string => line !== null);
    if (!entries.length) return "";
    return (
      `## Bundled workflow skills\n\n` +
      `When relevant to this task, read and follow these bundled skill guides:\n` +
      `${entries.join("\n")}\n\n`
    );
  }

  #row(id: number): TaskRow {
    const row = this.#store.listTaskRows().find((t) => t.id === id);
    if (!row) throw new Refused("no such task");
    return row;
  }

  #task(id: number): Task {
    const { prompt: _p, seenAt: _s, silent: _n, ...task } = this.#row(id);
    return task;
  }

  #writeFile(relPath: string, text: string): string {
    const file = path.join(this.#dataDir, relPath);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
  }

  detail(id: number): TaskDetail {
    return { ...this.#task(id), events: this.#store.taskEvents(id) };
  }

  #validate(projectId: number, input: TaskInput): void {
    if (!input.title.trim()) throw new Refused("a task needs a title");
    if (input.goalId !== null) {
      const goal = this.#store.listGoals().find((g) => g.id === input.goalId);
      if (goal?.projectId !== projectId)
        throw new Refused("the goal is not in this project");
    }
    if (!this.#sessions.hasAgent(input.agent))
      throw new Refused(`no such agent: ${input.agent}`);
    if (input.repo !== null) {
      if (!path.isAbsolute(input.repo))
        throw new Refused(`repo must be an absolute path: ${input.repo}`);
      let isDir = false;
      try {
        isDir = statSync(input.repo).isDirectory();
      } catch {
        isDir = false;
      }
      if (!isDir)
        throw new Refused(`not a folder on this machine: ${input.repo}`);
    }
  }

  create(projectId: number, input: TaskInput): Task {
    if (!this.#store.listProjects().some((p) => p.id === projectId))
      throw new Refused("no such project");
    this.#validate(projectId, input);
    const id = this.#store.createTask(projectId, input);
    return this.#task(id);
  }

  update(id: number, input: TaskInput): Task {
    const row = this.#row(id);
    if (row.state !== "queued")
      throw new Refused(`a task in "${row.state}" cannot be edited`);
    this.#validate(row.projectId, input);
    this.#store.updateTask(id, input);
    return this.#task(id);
  }

  orderQueue(projectId: number, ids: number[]): void {
    const queued = this.#store
      .listTasks()
      .filter(
        (t) =>
          t.projectId === projectId &&
          t.goalId === null &&
          t.state === "queued" &&
          !t.archived,
      )
      .map((t) => t.id);
    if (
      ids.length !== queued.length ||
      new Set(ids).size !== ids.length ||
      !ids.every((id) => queued.includes(id))
    )
      throw new Refused(
        "the order must list each queued one-off task of the project once",
      );
    this.#store.orderQueue(ids);
  }

  orderGoalQueue(goalId: number, ids: number[]): void {
    const queued = this.#store
      .listTasks()
      .filter((t) => t.goalId === goalId && t.state === "queued" && !t.archived)
      .map((t) => t.id);
    if (
      ids.length !== queued.length ||
      new Set(ids).size !== ids.length ||
      !ids.every((id) => queued.includes(id))
    )
      throw new Refused(
        "the order must list each queued task of the goal once",
      );
    this.#store.orderQueue(ids);
  }

  /** Kicks off or pauses a project's one-off queue. */
  setRunning(projectId: number, running: boolean): void {
    if (!this.#store.setProjectRunning(projectId, running))
      throw new Refused("no such project");
  }

  /** Kicks off or pauses a goal's input queue. */
  setGoalRunning(goalId: number, running: boolean): void {
    if (!this.#store.setGoalRunning(goalId, running))
      throw new Refused("no such goal");
  }

  /** Starts a single queued task right away. */
  async startNow(id: number): Promise<Task> {
    const row = this.#row(id);
    if (row.state !== "queued")
      throw new Refused(`a task in "${row.state}" cannot be started`);
    await this.#launchTask(row);
    return this.#task(id);
  }

  /** Opens an interactive Claude Code or Codex session to scope work and create tasks. */
  async startScoping(
    projectId: number,
    options: { goalId?: number | null; folder?: string; agent?: string },
  ) {
    const project = this.#store.listProjects().find((p) => p.id === projectId);
    if (!project) throw new Refused("no such project");
    const goal =
      options.goalId != null
        ? this.#store.listGoals().find((g) => g.id === options.goalId)
        : null;
    if (options.goalId != null && goal?.projectId !== projectId)
      throw new Refused("the goal is not in this project");
    const settings = this.#store.getSettings();
    const agent = options.agent || settings.defaultAgent;
    if (!this.#sessions.hasAgent(agent))
      throw new Refused(`no such agent: ${agent}`);

    const session = await this.#sessions.create(projectId, {
      folder: options.folder?.trim() || settings.defaultFolder,
      agent,
      goalId: goal?.id ?? null,
      name: goal ? `Scope: ${goal.title}` : `Scope: ${project.name}`,
    });
    const repoHint = options.folder?.trim()
      ? `--repo "${options.folder.trim()}"`
      : "[--repo /absolute/path/to/repo]";
    const brief = this.#writeFile(
      path.join("sessions", String(session.id), "scope.md"),
      `# Scope tasks for ${project.name}\n\n` +
        (goal
          ? `## Goal: ${goal.title}\n\n${goal.description || "(no description)"}\n\n`
          : "") +
        this.#scopeSkillsSection(settings.useBundledSkills) +
        `Talk with the user to break this work into concrete, well-scoped tasks.\n` +
        `Ask clarifying questions first. Do not start coding.\n\n` +
        `When the user agrees on the tasks, create each task in the queue by running:\n` +
        `    "$ZQ_TASK" --title "<short title>" --description "<details>" --exit-criteria "<how to prove it is done>" ${repoHint} --agent ${agent}\n\n` +
        `For multi-line text, you can also pipe JSON:\n` +
        `    "$ZQ_TASK" - <<'EOF'\n` +
        `    {"title":"...","description":"...","exitCriteria":"...","repo":${JSON.stringify(options.folder?.trim() || null)},"agent":${JSON.stringify(agent)}}\n` +
        `    EOF\n`,
    );
    this.#scopingPrompts.set(session.id, {
      line: `Read the file ${brief} and help the user scope tasks for this work.`,
      createdAt: Date.now(),
    });
    return session;
  }

  /** Marks a task Done (after the user reviews and merges the PR) and ends its session. */
  async done(id: number): Promise<Task> {
    const row = this.#row(id);
    if (row.state === "done" || row.state === "canceled")
      throw new Refused(`a task in "${row.state}" cannot be marked done`);
    if (row.sessionId) await this.#sessions.end(row.sessionId);
    this.#store.setTask(row, {
      state: "done",
      stateReason: "Marked done by the user",
      sessionId: null,
      prompt: null,
      silent: 0,
    });
    return this.#task(id);
  }

  /** Archives or unarchives a task in any state. Ends its live session when archiving. */
  async setTaskArchived(id: number, archived: boolean): Promise<Task> {
    const row = this.#row(id);
    if (archived && row.sessionId) {
      await this.#sessions.end(row.sessionId);
      this.#store.setTask(row, { sessionId: null, prompt: null, silent: 0 });
    }
    this.#store.setTaskArchived(id, archived);
    return this.#task(id);
  }

  /** Permanently deletes a task, ending any live session and removing its files. */
  async deleteTask(id: number): Promise<void> {
    const row = this.#row(id);
    if (row.sessionId) await this.#sessions.end(row.sessionId);
    rmSync(path.join(this.#dataDir, "tasks", String(id)), {
      recursive: true,
      force: true,
    });
    this.#store.deleteTask(id);
  }

  /** Cancels a task before Done and ends its session. */
  async cancel(id: number): Promise<Task> {
    const row = this.#row(id);
    if (row.state === "done" || row.state === "canceled")
      throw new Refused(`a task in "${row.state}" cannot be canceled`);
    if (row.sessionId) await this.#sessions.end(row.sessionId);
    this.#store.setTask(row, {
      state: "canceled",
      stateReason: "Canceled by the user",
      sessionId: null,
      prompt: null,
      silent: 0,
    });
    return this.#task(id);
  }

  /** Sends a task in Review back to the agent with the user's feedback. */
  async sendBack(id: number, text: string): Promise<Task> {
    const row = this.#row(id);
    if (row.state !== "review")
      throw new Refused(`a task in "${row.state}" cannot be sent back`);
    if (!text.trim()) throw new Refused("specify changes needed");

    const file = this.#writeFile(
      path.join("tasks", String(id), `feedback-${Date.now()}.md`),
      `# Feedback from review\n\n` +
        `${text.trim()}\n\n` +
        (row.prUrl ? `Update the existing PR: ${row.prUrl}\n\n` : "") +
        `Address the feedback, run a fresh review subagent on your changes, push your updates, and run:\n` +
        `    "$ZQ_REPORT" done "${row.prUrl ?? "<PR URL or summary>"}"\n`,
    );
    const prompt = `Read the file ${file} and address the review feedback.`;

    const live = row.sessionId !== null && this.#sessions.has(row.sessionId);
    if (live) {
      this.#store.setTask(row, {
        state: "working",
        stateReason: "Sent back by the user",
        prompt,
        silent: 0,
      });
    } else {
      const session = await this.#sessions.create(row.projectId, {
        folder: row.repo ?? undefined,
        name: row.title,
        agent: row.agent,
        goalId: row.goalId,
      });
      this.#store.setTask(row, {
        state: "working",
        stateReason: "Sent back by the user",
        sessionId: session.id,
        prompt,
        seenAt: null,
        silent: 0,
      });
    }
    return this.#task(id);
  }

  /** Clears Needs you and lets the task continue. */
  continue(id: number): Task {
    const row = this.#row(id);
    if (row.state !== "needs-you")
      throw new Refused(`a task in "${row.state}" does not need you`);
    this.#store.setTask(row, {
      state: "working",
      stateReason: "Continued by the user",
      silent: 0,
      prompt: row.stateReason === RESTORED ? CONTINUE : row.prompt,
    });
    return this.#task(id);
  }

  /** Called once after reboot restore with the session IDs that were recreated. */
  restored(sessionIds: number[]): void {
    for (const row of this.#store.listTaskRows()) {
      if (row.state !== "working" || !sessionIds.includes(row.sessionId ?? -1))
        continue;
      this.#store.setTask(
        row,
        this.#settings.restore === "continue"
          ? { prompt: CONTINUE }
          : { state: "needs-you", stateReason: RESTORED },
      );
    }
  }

  forgetProject(projectId: number): void {
    for (const task of this.#store.listTasks()) {
      if (task.projectId !== projectId) continue;
      rmSync(path.join(this.#dataDir, "tasks", String(task.id)), {
        recursive: true,
        force: true,
      });
    }
  }

  /** One reconcile and dispatch pass. Safe to run at any time. */
  async tick(): Promise<void> {
    if (this.#busy) return;
    this.#busy = true;
    try {
      const sessions = await this.#sessions.list();
      await this.#stepScopingPrompts(sessions);
      const archivedProjects = new Set(
        this.#store
          .listProjects()
          .filter((p) => p.archived)
          .map((p) => p.id),
      );
      for (const row of this.#store.listTaskRows()) {
        if (row.archived || archivedProjects.has(row.projectId)) continue;
        if (row.state === "working" || row.state === "needs-you")
          await this.#stepTask(row, sessions);
      }
      await this.#startNext();
    } finally {
      this.#busy = false;
    }
  }

  async #stepScopingPrompts(sessions: Session[]): Promise<void> {
    for (const [sessionId, pending] of this.#scopingPrompts) {
      const session = sessions.find((s) => s.id === sessionId);
      if (!session) {
        this.#scopingPrompts.delete(sessionId);
        continue;
      }
      const ready = this.#sessions.reportsStart(session.agent)
        ? session.status === "idle"
        : Date.now() - pending.createdAt > 5000;
      if (!ready) continue;
      try {
        await this.#sessions.type(sessionId, pending.line);
        this.#scopingPrompts.delete(sessionId);
      } catch {
        // Agent program is not in front yet; try on the next tick.
      }
    }
  }

  async #launchTask(row: TaskRow): Promise<void> {
    const goal =
      row.goalId !== null
        ? this.#store.listGoals().find((g) => g.id === row.goalId)
        : null;
    const isCode = row.repo !== null;
    const settings = this.#store.getSettings();
    const brief = this.#writeFile(
      path.join("tasks", String(row.id), "brief.md"),
      `# ${row.title}\n\n` +
        (goal ? `Goal: ${goal.title}\n\n` : "") +
        `${row.description || "(no description)"}\n\n` +
        `## Exit criteria\n\n` +
        `${row.exitCriteria || "(none specified — verify your work cleanly)"}\n\n---\n\n` +
        this.#taskSkillsSection(settings.useBundledSkills) +
        (isCode
          ? `## Workflow\n\n` +
            `1. You are in ${row.repo}. Create a new git branch (for example \`zq/task-${row.id}\`) from the main branch before making changes. Do not commit directly to main.\n` +
            `2. Implement the task and verify every exit criterion.\n` +
            `3. Review loop: spawn a separate review subagent in a fresh context to review your diff against the task description and exit criteria. Fix any real findings and re-run a fresh review subagent until it approves (up to 3 rounds). If still stuck after 3 rounds, run "$ZQ_REPORT" blocked "<why>".\n` +
            `4. Commit your changes, push your branch, and open a pull request with \`gh pr create\`.\n` +
            `5. As your last step, run:\n` +
            `    "$ZQ_REPORT" done "<PR URL> - <one-line summary>"\n\n`
          : `## Workflow\n\n` +
            `1. Complete the task and verify every exit criterion.\n` +
            `2. If you changed any code, run a review loop: spawn a separate review subagent in a fresh context to review your diff against the task description and exit criteria. Fix any real findings and re-run a fresh review subagent until it approves (up to 3 rounds). If still stuck after 3 rounds, run "$ZQ_REPORT" blocked "<why>".\n` +
            `3. As your last step, run:\n` +
            `    "$ZQ_REPORT" done "<short summary or output file path>"\n\n`) +
        `If you need an answer from the user at any point, run:\n` +
        `    "$ZQ_REPORT" blocked "<your question>"\n`,
    );

    const session = await this.#sessions.create(row.projectId, {
      folder: row.repo ?? undefined,
      name: row.title,
      agent: row.agent,
      goalId: row.goalId,
    });
    this.#store.setTask(row, {
      state: "working",
      stateReason: "Agent started",
      sessionId: session.id,
      prompt: `Read the file ${brief} and complete the task.`,
      seenAt: null,
      silent: 0,
    });
  }

  async #stepTask(row: TaskRow, sessions: Session[]): Promise<void> {
    const needs = (reason: string) => {
      if (row.state !== "needs-you" || row.stateReason !== reason)
        this.#store.setTask(row, { state: "needs-you", stateReason: reason });
    };
    const session = sessions.find((s) => s.id === row.sessionId);
    if (!session) return needs("Session ended");

    const type = async (line: string, change: Partial<TaskRow>) => {
      try {
        await this.#sessions.type(session.id, line);
        this.#store.setTask(row, { ...change, seenAt: session.statusAt });
      } catch {
        // Agent is not in front yet; try again next tick.
      }
    };

    switch (session.status) {
      case "done": {
        if (row.prompt) return type(row.prompt, { prompt: null, silent: 0 });
        if (session.statusAt === row.seenAt) break;
        const text = (session.statusText ?? "").trim();
        const prUrl = URL_PATTERN.exec(text)?.[0] ?? row.prUrl;
        return this.#store.setTask(row, {
          state: "review",
          stateReason: prUrl ? "PR ready for review" : "Ready for review",
          prUrl,
          summary: text || row.summary,
          seenAt: session.statusAt,
          silent: 0,
        });
      }
      case "blocked":
        return needs(`Agent asks: ${session.statusText ?? ""}`.trim());
      case "permission":
        return needs("Agent waits for permission");
      case "exited":
        return needs(
          `Agent exited${session.statusText ? ` with code ${session.statusText}` : ""}`,
        );
      case "failed":
        return needs(session.statusText ?? "Agent did not start");
      case "working":
        if (row.state === "needs-you")
          this.#store.setTask(row, {
            state: "working",
            stateReason: "Agent resumed",
            silent: 0,
          });
        break;
      case "idle":
        if (row.state === "needs-you" && row.stateReason === NO_START)
          this.#store.setTask(row, {
            state: "working",
            stateReason: "Agent started",
          });
        else if (row.state === "needs-you") return;
        if (row.prompt) return type(row.prompt, { prompt: null, silent: 0 });
        if (session.statusAt === row.seenAt) break;
        if (row.silent > 0)
          return needs("Agent ended two turns without a report");
        return type(REPORT, { silent: 1 });
      default:
        if (this.#sessions.reportsStart(session.agent)) {
          const limit = this.#settings.startLimitSeconds * 1000;
          if (
            row.state !== "needs-you" &&
            Date.now() - Date.parse(row.stateAt) > limit
          )
            needs(NO_START);
          return;
        }
        if (
          row.prompt &&
          row.state !== "needs-you" &&
          Date.now() - Date.parse(row.stateAt) > 5000
        )
          return type(row.prompt, { prompt: null });
    }

    const last = Math.max(
      Date.parse(row.stateAt),
      Date.parse(session.statusAt ?? row.stateAt),
    );
    const minutes = this.#settings.limitMinutes;
    if (row.state !== "needs-you" && Date.now() - last > minutes * 60_000)
      needs(`No report for ${minutes} minutes`);
  }

  async #startNext(): Promise<void> {
    const projects = this.#store.listProjects();
    const goals = this.#store.listGoals();
    const tasks = this.#store.listTaskRows();
    const appSettings = this.#store.getSettings();
    const archivedProjects = new Set(
      projects.filter((p) => p.archived).map((p) => p.id),
    );
    const active = tasks.filter(
      (t) =>
        !t.archived &&
        !archivedProjects.has(t.projectId) &&
        t.state === "working",
    );
    let free = appSettings.maxConcurrentTasks - active.length;
    const repoCounts = new Map<string, number>();
    for (const t of tasks) {
      if (
        !t.archived &&
        !archivedProjects.has(t.projectId) &&
        (t.state === "working" || t.state === "needs-you") &&
        t.repo
      ) {
        repoCounts.set(t.repo, (repoCounts.get(t.repo) ?? 0) + 1);
      }
    }

    const launchQueue = async (
      queued: TaskRow[],
      onEmpty: () => void,
    ): Promise<void> => {
      if (queued.length === 0) {
        onEmpty();
        return;
      }
      for (const row of queued) {
        if (free <= 0) return;
        if (
          row.repo &&
          (repoCounts.get(row.repo) ?? 0) >= appSettings.maxTasksPerRepo
        )
          continue;
        try {
          await this.#launchTask(row);
          if (row.repo)
            repoCounts.set(row.repo, (repoCounts.get(row.repo) ?? 0) + 1);
          free--;
        } catch (error) {
          this.#store.setTask(row, {
            state: "needs-you",
            stateReason: `Start failed: ${(error as Error).message}`,
          });
        }
      }
    };

    for (const goal of goals) {
      if (goal.archived || !goal.running || archivedProjects.has(goal.projectId))
        continue;
      const queued = tasks.filter(
        (t) => t.goalId === goal.id && t.state === "queued" && !t.archived,
      );
      await launchQueue(queued, () =>
        this.#store.setGoalRunning(goal.id, false),
      );
      if (free <= 0) return;
    }

    for (const project of projects) {
      if (project.archived || !project.running) continue;
      const queued = tasks.filter(
        (t) =>
          t.projectId === project.id &&
          t.goalId === null &&
          t.state === "queued" &&
          !t.archived,
      );
      await launchQueue(queued, () =>
        this.#store.setProjectRunning(project.id, false),
      );
      if (free <= 0) return;
    }
  }
}
