import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Tmux, type Connection } from "../server/tmux.ts";

const dataDir = mkdtempSync(path.join(os.tmpdir(), "zq-tmux-"));
const folder = realpathSync(mkdtempSync(path.join(os.tmpdir(), "zq-cwd-")));
const tmux = new Tmux(`zq-test-tmux-${process.pid}`, dataDir);
after(() => tmux.endAll());

const SIZE = { cols: 80, rows: 12 };

// A terminal view for tests: collects everything the session sends.
function view(name: string, size = SIZE) {
  let text = "";
  let closed = false;
  const connection: Connection = tmux.connect(
    name,
    size,
    (bytes) => (text += bytes.toString("utf8")),
    () => (closed = true),
  );
  const until = async (test: (text: string) => boolean) => {
    for (let i = 0; i < 100; i++) {
      if (test(text)) return text;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`timed out; the view received: ${JSON.stringify(text)}`);
  };
  return { connection, until, isClosed: () => closed };
}

test("list tells 'tmux does not run' apart from 'no sessions'", async () => {
  // Restore depends on this: null means a reboot, an empty list means every shell exited.
  assert.equal(await tmux.list(), null);
  await tmux.create("zq-900", folder);
  await tmux.end("zq-900");
  assert.deepEqual(await tmux.list(), []);
});

test("a session starts a shell in its folder, and list names the program in front", async () => {
  await tmux.create("zq-1", folder);
  const shell = view("zq-1");
  shell.connection.write("pwd\r");
  await shell.until((text) => text.includes(folder));
  const live = await tmux.list();
  assert.deepEqual(
    live?.map((s) => s.name),
    ["zq-1"],
  );
  assert.match(live![0].front, /sh$/);
  shell.connection.close();
});

test("a name matches exactly: zq-1 never reaches zq-10", async () => {
  // tmux matches a name by prefix unless told otherwise. A line for an ended session must not
  // be typed into another session.
  await tmux.create("zq-10", folder);
  await tmux.end("zq-1");
  await assert.rejects(tmux.type("zq-1", "echo wrong-session"));
  const other = view("zq-10");
  other.connection.write("echo still-alone\r");
  const text = await other.until((t) => t.includes("still-alone\r\n"));
  assert.ok(!text.includes("wrong-session"));
  other.connection.close();
  await tmux.end("zq-10");
});

test("type refuses when another program is in front", async () => {
  await tmux.create("zq-2", folder);
  const shell = view("zq-2");
  const front = (await tmux.list())![0].front;
  await tmux.type("zq-2", "echo typed-$((40+2))", [front]);
  await shell.until((t) => t.includes("typed-42"));

  await tmux.type("zq-2", "cat", [front]);
  for (let i = 0; i < 100 && (await tmux.list())![0].front !== "cat"; i++)
    await new Promise((r) => setTimeout(r, 50));
  await assert.rejects(
    tmux.type("zq-2", "echo for-the-shell-only", [front]),
    /"cat" is in front/,
  );
  shell.connection.write("\x03");
  shell.connection.close();
  await tmux.end("zq-2");
});

test("a new view replays earlier output, with multi-byte characters intact", async () => {
  await tmux.create("zq-3", folder);
  const first = view("zq-3");
  first.connection.write(
    "printf 'caf\\303\\251 \\342\\224\\200\\342\\224\\200 %s\\n' {1..40}\r",
  );
  await first.until((t) => t.includes("café ── 40"));
  first.connection.close();

  // A page reload is a new view. It must show the screen and the scrolled-off history.
  const second = view("zq-3");
  const text = await second.until((t) => t.includes("café ── 40"));
  assert.ok(text.includes("café ── 1\r\n"), "history is replayed");
  second.connection.close();
  await tmux.end("zq-3");
});

test("a paste is bracketed only when the program in front asked for it", async () => {
  await tmux.create("zq-4", folder);
  const shell = view("zq-4");
  // cat -v shows the bracket codes if tmux sends them. A plain cat did not ask for them, and
  // an unasked bracket code would appear as garbage in the program.
  shell.connection.write("cat -v\r");
  await new Promise((r) => setTimeout(r, 500));
  shell.connection.paste("plain");
  const plain = await shell.until((t) => t.includes("plain"));
  assert.ok(!plain.includes("^[[200~"));
  shell.connection.write("\x03");

  shell.connection.write("printf '\\033[?2004h'; cat -v\r");
  await new Promise((r) => setTimeout(r, 500));
  shell.connection.paste("one\ntwo");
  await shell.until((t) => t.includes("^[[200~one"));
  shell.connection.write("\x03");
  shell.connection.close();
  await tmux.end("zq-4");
});

test("a view closes when its session ends", async () => {
  await tmux.create("zq-5", folder);
  const shell = view("zq-5");
  await shell.until((t) => t.length > 0);
  await tmux.end("zq-5");
  for (let i = 0; i < 100 && !shell.isClosed(); i++)
    await new Promise((r) => setTimeout(r, 50));
  assert.ok(shell.isClosed());
});
