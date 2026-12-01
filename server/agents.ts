import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * An agent is a settings entry, not code. Any CLI agent works with only `start`.
 * In `start` and `resume`: {id} is the agent's session ID, {hooks} is the path of the hooks file.
 * In `hooks`: {report} is the report command.
 */
export interface AgentSetting {
  name: string;
  start: string;
  /** Without it, a restored session starts new in the same folder. */
  resume?: string;
  /** "tool": the tool makes the first ID and passes it as {id}. "report": a "started" report brings it. */
  idFrom: "tool" | "report";
  /** The content of a file that the agent loads, with the hook lines that report status. */
  hooks?: unknown;
  /**
   * Hooks for the agent's own settings file, in the user's home folder. They are optional
   * (server/hooks.ts installs them) and report for an agent that the user starts by hand.
   */
  ownHooks?: { file: string; hooks: unknown };
  /** The program name when the agent is in front. It names an agent that the user started by hand. */
  process?: string;
}

const hook = (event: string, matcher?: string) => [
  {
    ...(matcher ? { matcher } : {}),
    hooks: [{ type: "command", command: `{report} ${event} -` }],
  },
];

// Checked live against Claude Code 2.1.332.
// The hooks reach Claude Code through --settings, so a nested `claude` run does not have them
// and cannot report as this session.
const CLAUDE_HOOKS = {
  SessionStart: hook("started"),
  UserPromptSubmit: hook("working"),
  // The only event after a permission is granted.
  PostToolUse: hook("working"),
  PermissionRequest: hook("permission"),
  Stop: hook("turn-ended"),
  // A denied permission sends no event. This one arrives after a minute without input.
  Notification: hook("turn-ended", "idle_prompt"),
};
const CLAUDE: AgentSetting = {
  name: "Claude Code",
  start: "claude --session-id {id} --settings {hooks}",
  resume: "claude --resume {id} --settings {hooks}",
  idFrom: "tool",
  process: "claude",
  hooks: { hooks: CLAUDE_HOOKS },
  ownHooks: { file: ".claude/settings.json", hooks: CLAUDE_HOOKS },
};

// Checked live against Codex 0.172.0.
// Codex takes no hooks file on the command line and runs a hook only after the user trusts it
// in Codex. So status and resume work only with the own-settings hooks installed and trusted.
const CODEX: AgentSetting = {
  name: "Codex",
  // --no-daemon: with Codex's shared background process, hooks run there and not in this window.
  start: "codex --no-daemon",
  resume: "codex --no-daemon resume {id}",
  idFrom: "report",
  process: "codex",
  ownHooks: {
    file: ".codex/hooks.json",
    hooks: {
      SessionStart: hook("started"),
      UserPromptSubmit: hook("working"),
      PostToolUse: hook("working"),
      PermissionRequest: hook("permission"),
      Stop: hook("turn-ended"),
    },
  },
};

/** The shipped settings, plus the entries of `<dataDir>/agents.json`, which win on the same key. */
export function loadAgents(dataDir: string): Record<string, AgentSetting> {
  const file = path.join(dataDir, "agents.json");
  const own = existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, AgentSetting>)
    : {};
  for (const [key, setting] of Object.entries(own)) {
    if (typeof setting.start !== "string" || !setting.start.trim())
      throw new Error(`agents.json: "${key}" needs a start command`);
    setting.name ??= key;
    setting.idFrom ??= "report";
  }
  return { claude: CLAUDE, codex: CODEX, ...own };
}

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

export function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) =>
    key in values ? quote(values[key]) : whole,
  );
}
