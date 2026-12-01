import { test } from "node:test";
import assert from "node:assert/strict";
import {
  Caffeinate,
  shouldPreventSleep,
  type CaffeinateChild,
} from "../server/caffeinate.ts";

test("shouldPreventSleep respects off, working, and always modes", () => {
  const idle = [
    { state: "queued", archived: false },
    { state: "review", archived: false },
    { state: "working", archived: true },
  ];
  const busy = [...idle, { state: "working", archived: false }];

  assert.equal(shouldPreventSleep("off", busy), false);
  assert.equal(shouldPreventSleep("working", idle), false);
  assert.equal(shouldPreventSleep("working", busy), true);
  assert.equal(shouldPreventSleep("always", []), true);
});

test("Caffeinate supports macOS caffeinate, Linux systemd-inhibit, missing binaries, and unsupported platforms", () => {
  const calls: {
    command: string;
    args: string[];
    killed: boolean;
    emit: (event: "exit" | "error") => void;
  }[] = [];
  const spawn = (command: string, args: string[]): CaffeinateChild => {
    const listeners = new Map<string, () => void>();
    const record = {
      command,
      args,
      killed: false,
      emit: (event: "exit" | "error") => listeners.get(event)?.(),
    };
    calls.push(record);
    return {
      kill: () => {
        record.killed = true;
        return true;
      },
      once: (event, listener) => {
        listeners.set(event, listener);
      },
    };
  };

  const win = new Caffeinate({ platform: "win32", pid: 42, spawn });
  win.sync(true);
  assert.equal(win.active, false);
  assert.equal(calls.length, 0);

  const mac = new Caffeinate({ platform: "darwin", pid: 42, spawn });
  mac.sync(true);
  mac.sync(true);
  assert.equal(mac.active, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, "caffeinate");
  assert.deepEqual(calls[0].args, ["-i", "-w", "42"]);

  // Unexpected exit clears state so the next sync restarts it.
  calls[0].emit("exit");
  assert.equal(mac.active, false);
  mac.sync(true);
  assert.equal(calls.length, 2);
  mac.stop();
  assert.equal(mac.active, false);
  assert.equal(calls[1].killed, true);

  const linux = new Caffeinate({ platform: "linux", pid: 99, spawn });
  linux.sync(true);
  assert.equal(linux.active, true);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].command, "systemd-inhibit");
  assert.deepEqual(calls[2].args, [
    "--what=idle:sleep",
    "--who=ZenQueue",
    "--why=ZenQueue active",
    "sleep",
    "infinity",
  ]);
  linux.stop();
  assert.equal(calls[2].killed, true);

  // Missing binary ("error") disables further retries instead of respawning every tick.
  const missing = new Caffeinate({ platform: "linux", pid: 99, spawn });
  missing.sync(true);
  assert.equal(calls.length, 4);
  calls[3].emit("error");
  assert.equal(missing.active, false);
  missing.sync(true);
  assert.equal(calls.length, 4);
});
