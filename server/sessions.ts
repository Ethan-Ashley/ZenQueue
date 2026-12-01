import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fill, type AgentSetting } from "./agents.ts";
import type { Store, SessionRow } from "./store.ts";
import type { Tmux } from "./tmux.ts";
import type {
  Agent,
  NewSession,
  Session,
  SessionStatus,
} from "../shared/types.ts";

export const tmuxName = (id: number) => `zq-${id}`;

export interface SessionsOptions {
  store: Store;
  tmux: Tmux;
  agents: Record<string, AgentSetting>;
  dataDir: string;
  binDir: string;
  startLimitMs?: number;
}

const EVENTS: Record<string, SessionStatus> = {
  started: "idle",
  working: "working",
  permission: "permission",
  "turn-ended": "idle",
  done: "done",
  blocked: "blocked",
  exited: "exited",
};

const SHELL = path.basename(process.env.SHELL ?? "sh");

/** Joins what the store knows about sessions with what tmux runs. */
export class Sessions {
  #store: Store;
  #tmux: Tmux;
  #agents: Record<string, AgentSetting>;
  #dataDir: string;
  #binDir: string;
  #startLimitMs: number;

  constructor(options: SessionsOptions) {
    this.#store = options.store;
    this.#tmux = options.tmux;
    this.#agents = options.agents;
    this.#dataDir = options.dataDir;
    this.#binDir = options.binDir;
    this.#startLimitMs = options.startLimitMs ?? 30_000;
  }

  agents(): Agent[] {
    return Object.entries(this.#agents).map(([key, { name }]) => ({
      key,
      name,
    }));
  }

  hasAgent(key: string): boolean {
    return key in this.#agents;
  }

  async list(): Promise<Session[]> {
    const live = await this.#tmux.list();
    const front = new Map(live?.map((s) => [s.name, s.front]));
    const result: Session[] = [];
    for (const row of this.#store.listSessions()) {
      const program = front.get(tmuxName(row.id));
      if (live !== null && program === undefined) {
        this.#store.endSession(row.id);
        continue;
      }
      const { agentSessionId: _a, reportSecret: _r, ...shown } = row;
      if (
        row.agent &&
        program === SHELL &&
        !["starting", "exited", "failed"].includes(row.status ?? "") &&
        Date.now() - Date.parse(row.statusAt ?? "") > 3000
      ) {
        this.#store.setSessionStatus(row.id, "exited", null);
        shown.status = "exited";
        shown.statusText = null;
      }
      if (shown.status === "starting" && !this.#agents[row.agent ?? ""]?.hooks)
        shown.status = null;
      const detectedKey =
        Object.entries(this.#agents).find(
          ([, s]) => program && s.process === program,
        )?.[0] ?? null;
      const activeAgent =
        detectedKey ??
        (row.agent && shown.status !== "exited" && shown.status !== "failed"
          ? row.agent
          : null);
      result.push({ ...shown, activeAgent, front: program ?? "" });
    }
    return result;
  }

  async create(projectId: number, input: NewSession): Promise<SessionRow> {
    const project = this.#store.listProjects().find((p) => p.id === projectId);
    if (!project) throw new RangeError("no such project");
    const setting = input.agent ? this.#agents[input.agent] : undefined;
    if (input.agent && !setting)
      throw new RangeError(`no such agent setting: ${input.agent}`);

    const defaultFolder = this.#store.getSettings().defaultFolder;
    const fallback = existsSync(defaultFolder) ? defaultFolder : os.homedir();
    const folder = input.folder?.trim() || fallback;
    if (input.folder?.trim()) {
      if (!path.isAbsolute(folder))
        throw new RangeError(`not an absolute path: ${folder}`);
      let isDir = false;
      try {
        isDir = statSync(folder).isDirectory();
      } catch {
        isDir = false;
      }
      if (!isDir) throw new RangeError(`not a folder on this machine: ${folder}`);
    }

    const name =
      input.name?.trim() ||
      setting?.name ||
      (input.folder?.trim() ? path.basename(folder) : "Shell");
    const row = this.#store.createSession({
      projectId,
      goalId: input.goalId ?? null,
      name,
      folder,
      agent: input.agent ?? null,
      agentSessionId: setting?.idFrom === "tool" ? randomUUID() : null,
      reportSecret: randomBytes(24).toString("hex"),
    });
    try {
      await this.#tmux.create(tmuxName(row.id), folder, this.#env(row));
      if (setting) await this.#startAgent(row, setting, setting.start);
    } catch (error) {
      await this.end(row.id);
      throw error;
    }
    return row;
  }

  #env(row: SessionRow): Record<string, string> {
    return {
      ZQ_SESSION: String(row.id),
      ZQ_PROJECT: String(row.projectId),
      ZQ_GOAL: row.goalId ? String(row.goalId) : "",
      ZQ_REPORT_SECRET: row.reportSecret ?? "",
      ZQ_DATA_DIR: this.#dataDir,
      ZQ_REPORT: path.join(this.#binDir, "zq-report"),
      ZQ_TASK: path.join(this.#binDir, "zq-task"),
    };
  }

  async #startAgent(
    row: SessionRow,
    setting: AgentSetting,
    command: string,
  ): Promise<void> {
    const dir = path.join(this.#dataDir, "sessions", String(row.id));
    mkdirSync(dir, { recursive: true });
    const hooks = path.join(dir, "hooks.json");
    if (setting.hooks !== undefined) {
      const report = path.join(this.#binDir, "zq-report");
      writeFileSync(
        hooks,
        JSON.stringify(setting.hooks, null, 1).replaceAll("{report}", report),
      );
    }
    const line = fill(command, { id: row.agentSessionId ?? "", hooks });
    const start = path.join(dir, "start");
    writeFileSync(start, `${line}\n"$ZQ_REPORT" exited $?\n`);
    await this.#tmux.type(tmuxName(row.id), `. '${start}'`);
  }

  async type(id: number, line: string): Promise<void> {
    const row = this.#row(id);
    if (!row) throw new RangeError("no such session");
    const proc = this.#agents[row.agent ?? ""]?.process;
    await this.#tmux.type(tmuxName(id), line, proc ? [proc] : undefined);
  }

  reportsStart(agent: string | null): boolean {
    return this.#agents[agent ?? ""]?.hooks !== undefined;
  }

  async restore(): Promise<number[]> {
    const live = new Set((await this.#tmux.list())?.map((s) => s.name));
    const restored: number[] = [];
    for (const row of this.#store.listSessions()) {
      if (live.has(tmuxName(row.id))) continue;
      restored.push(row.id);
      const folder = existsSync(row.folder) ? row.folder : os.homedir();
      await this.#tmux.create(tmuxName(row.id), folder, this.#env(row));
      const setting = row.agent ? this.#agents[row.agent] : undefined;
      if (!setting || row.status === "exited") continue;
      this.#restoreAgent(row, setting).catch((error) =>
        this.#store.setSessionStatus(row.id, "failed", String(error)),
      );
    }
    return restored;
  }

  async #restoreAgent(row: SessionRow, setting: AgentSetting): Promise<void> {
    const id = row.id;
    let command = setting.start;
    if (setting.resume && row.agentSessionId) {
      command = setting.resume;
    } else if (setting.idFrom === "tool") {
      row = { ...row, agentSessionId: randomUUID() };
      this.#store.setAgentSessionId(id, row.agentSessionId!);
    }
    this.#store.setSessionStatus(id, "starting", "restored after a restart");
    await this.#startAgent(row, setting, command);
    if (setting.hooks === undefined) return;

    const started = async () => {
      const end = Date.now() + this.#startLimitMs;
      while (Date.now() < end) {
        await new Promise((r) => setTimeout(r, 200));
        const status = this.#row(id)?.status;
        if (status === undefined) return true;
        if (status !== "starting" && status !== "exited") return true;
      }
      return false;
    };
    if (await started()) return;
    const front = (await this.#tmux.list())?.find(
      (s) => s.name === tmuxName(id),
    )?.front;
    if (front === SHELL) {
      this.#store.setSessionStatus(id, "starting", "restore, second try");
      await this.#startAgent(row, setting, command);
    }
    if (await started()) return;
    this.#store.setSessionStatus(
      id,
      "failed",
      "the agent did not report a start after the restore",
    );
  }

  #row(id: number): SessionRow | undefined {
    return this.#store.listSessions().find((r) => r.id === id);
  }

  /** Verifies a session's report secret and returns the session row, or null. */
  verifySecret(id: number, secret: string): SessionRow | null {
    const row = this.#row(id);
    const expected = Buffer.from(row?.reportSecret ?? "");
    const given = Buffer.from(secret);
    if (
      !row ||
      expected.length === 0 ||
      given.length !== expected.length ||
      !timingSafeEqual(given, expected)
    )
      return null;
    return row;
  }

  async end(id: number): Promise<boolean> {
    await this.#tmux.end(tmuxName(id));
    rmSync(path.join(this.#dataDir, "sessions", String(id)), {
      recursive: true,
      force: true,
    });
    return this.#store.endSession(id);
  }

  async endForProject(projectId: number): Promise<void> {
    for (const row of this.#store.listSessions())
      if (row.projectId === projectId) await this.end(row.id);
  }

  has(id: number): boolean {
    return this.#store.listSessions().some((row) => row.id === id);
  }

  report(
    id: number,
    secret: string,
    event: string,
    body: string,
    agent = "",
  ): boolean {
    const row = this.verifySecret(id, secret);
    if (!row) return false;
    const status = EVENTS[event];
    if (!status) throw new RangeError(`no such event: ${event}`);

    let hook: {
      session_id?: unknown;
      agent_id?: unknown;
      hook_event_name?: unknown;
    } = {};
    try {
      const parsed: unknown = JSON.parse(body);
      if (parsed && typeof parsed === "object") hook = parsed;
    } catch {
      // Plain text note from the agent or from the start line.
    }
    if (hook.agent_id !== undefined) return true;
    const reportedId =
      typeof hook.session_id === "string" ? hook.session_id : null;
    if (event === "started") {
      if (agent in this.#agents && (!row.agent || row.status === "exited"))
        this.#store.setSessionAgent(id, agent);
      if (reportedId) this.#store.setAgentSessionId(id, reportedId);
    } else if (reportedId && reportedId !== row.agentSessionId) {
      return true;
    }
    if (
      event === "turn-ended" &&
      (row.status === "done" || row.status === "blocked")
    )
      return true;
    if (
      event === "working" &&
      (row.status === "done" || row.status === "blocked") &&
      hook.hook_event_name !== "UserPromptSubmit"
    )
      return true;
    if (status === "idle" && row.status === "idle") return true;
    const note =
      hook.session_id === undefined ? body.trim().slice(0, 2000) : "";
    this.#store.setSessionStatus(id, status, note || null);
    return true;
  }

  readSavedReports(): void {
    const dir = path.join(this.#dataDir, "reports");
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of names) {
      const file = path.join(dir, name);
      const text = readFileSync(file, "utf8");
      const end = text.indexOf("\n");
      const [id, event, secret, agent] = text.slice(0, end).split(" ");
      try {
        this.report(
          Number(id),
          secret ?? "",
          event,
          text.slice(end + 1),
          agent,
        );
      } catch {
        // Ignore stale or unknown events on startup.
      }
      rmSync(file);
    }
  }
}
