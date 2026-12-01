import { spawn } from "node:child_process";
import type { PreventSleepMode } from "../shared/types.ts";

export interface CaffeinateChild {
  kill: (signal?: NodeJS.Signals) => boolean;
  once: (event: "exit" | "error", listener: () => void) => unknown;
}

export interface CaffeinateOptions {
  platform?: NodeJS.Platform;
  pid?: number;
  spawn?: (command: string, args: string[]) => CaffeinateChild;
}

export function shouldPreventSleep(
  mode: PreventSleepMode,
  tasks: { state: string; archived: boolean }[],
): boolean {
  if (mode === "always") return true;
  if (mode === "working")
    return tasks.some((task) => !task.archived && task.state === "working");
  return false;
}

function inhibitorCommand(
  platform: NodeJS.Platform,
  pid: number,
): [string, string[]] | null {
  if (platform === "darwin") return ["caffeinate", ["-i", "-w", String(pid)]];
  if (platform === "linux")
    return [
      "systemd-inhibit",
      [
        "--what=idle:sleep",
        "--who=ZenQueue",
        "--why=ZenQueue active",
        "sleep",
        "infinity",
      ],
    ];
  return null;
}

/** Prevents idle system sleep while active (macOS `caffeinate`, Linux `systemd-inhibit`). */
export class Caffeinate {
  #platform: NodeJS.Platform;
  #pid: number;
  #spawn: (command: string, args: string[]) => CaffeinateChild;
  #child: CaffeinateChild | null = null;
  #unavailable = false;

  constructor(options: CaffeinateOptions = {}) {
    this.#platform = options.platform ?? process.platform;
    this.#pid = options.pid ?? process.pid;
    this.#spawn =
      options.spawn ??
      ((command, args) => spawn(command, args, { stdio: "ignore" }));
  }

  get active(): boolean {
    return this.#child !== null;
  }

  sync(want: boolean): void {
    const cmd = inhibitorCommand(this.#platform, this.#pid);
    if (!cmd || this.#unavailable) return;
    if (want && !this.#child) {
      const [command, args] = cmd;
      const child = this.#spawn(command, args);
      this.#child = child;
      child.once("error", () => {
        if (this.#child === child) this.#child = null;
        this.#unavailable = true;
      });
      child.once("exit", () => {
        if (this.#child === child) this.#child = null;
      });
    } else if (!want && this.#child) {
      const child = this.#child;
      this.#child = null;
      child.kill("SIGTERM");
    }
  }

  stop(): void {
    this.sync(false);
  }
}
