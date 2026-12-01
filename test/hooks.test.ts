import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAgents } from "../server/agents.ts";
import { ownSettingsHooks, withHooks } from "../server/hooks.ts";

// The install changes a file that belongs to the user. It must keep everything that is theirs,
// and a remove must give back exactly what was there.
test("install keeps the user's own hooks, is the same when repeated, and remove undoes it", () => {
  const user = {
    model: "x",
    hooks: {
      PostToolUse: [
        { matcher: "Edit", hooks: [{ type: "command", command: "fmt.sh" }] },
      ],
    },
  };
  const add = ownSettingsHooks("claude", loadAgents("/nonexistent").claude);
  const installed = withHooks(user, add);
  assert.deepEqual(installed.hooks!.PostToolUse[0], user.hooks.PostToolUse[0]);
  assert.equal(installed.hooks!.PostToolUse.length, 2);
  assert.deepEqual(withHooks(installed, add), installed);
  assert.deepEqual(withHooks(installed), user);
  assert.deepEqual(withHooks(withHooks({}, add)), {});
});

// Claude Code runs in many terminals that are not sessions of the tool.
test("each installed hook does nothing outside a session and names the agent inside one", () => {
  const add = ownSettingsHooks("claude", loadAgents("/nonexistent").claude);
  const commands = Object.values(add).flatMap((entries) =>
    entries.flatMap((entry) => entry.hooks!.map((hook) => hook.command!)),
  );
  assert.equal(commands.length, 6);
  const codex = ownSettingsHooks("codex", loadAgents("/nonexistent").codex);
  assert.match(
    codex.SessionStart[0].hooks![0].command!,
    /ZQ_AGENT=codex ZQ_AGENT_PROGRAM=codex "\$ZQ_REPORT" started -$/,
  );
  for (const command of commands)
    assert.match(
      command,
      /^\[ -z "\$ZQ_REPORT" \] \|\| ZQ_AGENT=claude ZQ_AGENT_PROGRAM=claude "\$ZQ_REPORT" [a-z-]+ -$/,
    );
});
