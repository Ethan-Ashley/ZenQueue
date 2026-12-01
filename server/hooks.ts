import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadAgents, type AgentSetting } from "./agents.ts";

// Optional. Puts the report hooks into each agent's own settings file, so that an agent that
// the user starts by hand in a session also reports its status and can be resumed.
//   node server/hooks.ts install | remove | print
// Outside a session, ZQ_REPORT is not set and each hook does nothing.

type Entry = { hooks?: { command?: string }[] };
type Hooks = Record<string, Entry[]>;

const MARK = '"$ZQ_REPORT"';
const ours = (entry: Entry) =>
  entry.hooks?.some((hook) => hook.command?.includes(MARK)) ?? false;

/** The setting's hooks, in the form that runs from the agent's own settings file. */
export function ownSettingsHooks(key: string, setting: AgentSetting): Hooks {
  const report = `[ -z ${MARK} ] || ZQ_AGENT=${key} ZQ_AGENT_PROGRAM=${setting.process} ${MARK}`;
  const text = JSON.stringify(setting.ownHooks?.hooks ?? {});
  return JSON.parse(
    text.replaceAll("{report}", JSON.stringify(report).slice(1, -1)),
  );
}

/** Returns the settings with the tool's hooks removed and, with `add`, these hooks added. */
export function withHooks(
  settings: { hooks?: Hooks },
  add: Hooks = {},
): { hooks?: Hooks } {
  const hooks: Hooks = {};
  for (const event of new Set([
    ...Object.keys(settings.hooks ?? {}),
    ...Object.keys(add),
  ])) {
    const entries = [
      ...(settings.hooks?.[event] ?? []).filter((entry) => !ours(entry)),
      ...(add[event] ?? []),
    ];
    if (entries.length) hooks[event] = entries;
  }
  const { hooks: _old, ...rest } = settings;
  return Object.keys(hooks).length ? { ...rest, hooks } : rest;
}

if (import.meta.main) {
  const dataDir =
    process.env.ZQ_DATA_DIR ?? path.join(os.homedir(), ".zenqueue");
  const action = process.argv[2];
  if (!["install", "remove", "print"].includes(action)) {
    console.error("usage: node server/hooks.ts install | remove | print");
    process.exit(1);
  }
  for (const [key, setting] of Object.entries(loadAgents(dataDir))) {
    if (!setting.ownHooks) continue;
    const file = path.join(os.homedir(), setting.ownHooks.file);
    const add = ownSettingsHooks(key, setting);
    if (action === "print") {
      console.log(`${file}:\n${JSON.stringify({ hooks: add }, null, 2)}`);
      continue;
    }
    const before = existsSync(file);
    const settings = before ? JSON.parse(readFileSync(file, "utf8")) : {};
    // The first copy is the user's file without the tool's hooks. Keep it.
    const copy = `${file}.before-zenqueue`;
    if (before && !existsSync(copy)) copyFileSync(file, copy);
    const next = withHooks(settings, action === "install" ? add : {});
    if (Object.keys(next).length) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(next, null, 2) + "\n");
    } else if (before) rmSync(file);
    console.log(
      `${action === "install" ? "installed in" : "removed from"}: ${file}`,
    );
  }
}
