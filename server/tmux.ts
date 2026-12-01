import { execFile, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

// Component 4, the session runtime. Everything that knows about tmux is in this file.
// The rest of the tool uses five functions: create, type, connect, list, end.

// exit-empty off: the tmux server stays up when its last session ends. So "tmux runs and the
// session is missing" means the shell exited, and "tmux does not run" means a reboot or a crash.
const CONFIG = `set -g exit-empty off
set -g history-limit 20000
set -g status off
set -g mouse off
set -s escape-time 0
`;

export interface LiveSession {
  name: string;
  /** The program in front, for example "zsh" or "claude". */
  front: string;
}

export interface Connection {
  write(data: string): void;
  paste(text: string): void;
  resize(size: Size): void;
  close(): void;
}

export interface Size {
  cols: number;
  rows: number;
}

const clamp = (n: number, max: number) =>
  Math.min(max, Math.max(2, Math.floor(Number(n)) || 2));

// tmux escapes control-mode output: bytes below 32 and the backslash arrive as \ooo.
// This works on bytes, because tmux can cut a multi-byte character across two %output lines.
function unescapeOutput(src: Buffer): Buffer {
  const out = Buffer.alloc(src.length);
  let n = 0;
  for (let i = 0; i < src.length; i++) {
    if (src[i] === 0x5c && i + 3 < src.length) {
      out[n++] = parseInt(src.toString("latin1", i + 1, i + 4), 8);
      i += 3;
    } else {
      out[n++] = src[i];
    }
  }
  return out.subarray(0, n);
}

const startsWith = (line: Buffer, text: string) =>
  line.subarray(0, text.length).toString("latin1") === text;

// The name each terminal's front program was started under, by terminal device. tmux reports
// the name of the program file instead, and for Claude Code that is its version number.
function commandNames(): Promise<Map<string, string>> {
  return new Promise((resolve) =>
    execFile(
      "ps",
      ["-ax", "-o", "pid=,tpgid=,tty=,comm="],
      (_error, stdout) => {
        const names = new Map<string, string>();
        for (const line of stdout.split("\n")) {
          const [, pid, group, tty, command] =
            /^\s*(\d+)\s+(-?\d+)\s+(\S+)\s+(.+)$/.exec(line) ?? [];
          // The leader of the foreground process group is the program in front.
          if (pid && pid === group)
            names.set(
              `/dev/${tty}`,
              path.basename(command.trim()).replace(/^-/, ""),
            );
        }
        resolve(names);
      },
    ),
  );
}

export class Tmux {
  #base: string[];

  /** `socket` names a private tmux server, separate from the user's own tmux. */
  constructor(socket: string, dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    const config = path.join(dataDir, "tmux.conf");
    writeFileSync(config, CONFIG);
    this.#base = ["-L", socket, "-f", config];
  }

  #run(args: string[], input?: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = execFile(
        "tmux",
        [...this.#base, ...args],
        (error, stdout, stderr) =>
          error
            ? reject(new Error(stderr.trim() || error.message))
            : resolve(stdout),
      );
      if (input !== undefined) child.stdin?.end(input);
    });
  }

  // "=" asks tmux for an exact name. Without it, "zq-1" also matches "zq-10".
  #target = (name: string) => `=${name}:`;

  async create(
    name: string,
    folder: string,
    env: Record<string, string> = {},
  ): Promise<void> {
    await this.#run([
      "new-session",
      "-d",
      "-s",
      name,
      "-c",
      folder,
      "-x",
      "120",
      "-y",
      "36",
      ...Object.entries(env).flatMap(([key, value]) => [
        "-e",
        `${key}=${value}`,
      ]),
    ]);
  }

  /** The live sessions, or null when the tmux server does not run. */
  async list(): Promise<LiveSession[] | null> {
    try {
      const out = await this.#run([
        "list-sessions",
        "-F",
        "#{session_name}\t#{pane_current_command}\t#{pane_tty}",
      ]);
      const names = await commandNames();
      return out
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const [name, front, tty] = line.split("\t");
          return { name, front: names.get(tty) ?? front };
        });
    } catch (error) {
      if (/no server running|error connecting/.test(String(error))) return null;
      throw error;
    }
  }

  /**
   * Types one short line and presses Enter. With `inFront`, it types only when one of
   * those programs is in front, so text meant for an agent never reaches a shell or an editor.
   */
  async type(name: string, line: string, inFront?: string[]): Promise<void> {
    if (inFront) {
      // The same name that list() gives, so one check cannot disagree with the other.
      const front =
        (await this.list())?.find((session) => session.name === name)?.front ??
        "";
      if (!inFront.includes(front))
        throw new Error(`"${front || "nothing"}" is in front, not ${inFront}`);
    }
    await this.#run(["send-keys", "-t", this.#target(name), "-l", "--", line]);
    await this.#run(["send-keys", "-t", this.#target(name), "Enter"]);
  }

  async end(name: string): Promise<void> {
    await this.#run(["kill-session", "-t", `=${name}`]).catch(() => {});
  }

  async endAll(): Promise<void> {
    await this.#run(["kill-server"]).catch(() => {});
  }

  /**
   * Connects a terminal view to a session through tmux control mode. `onData` first
   * receives a replay of the history and the screen, then the session's live output as bytes.
   */
  connect(
    name: string,
    size: Size,
    onData: (bytes: Buffer) => void,
    onClose: () => void,
  ): Connection {
    const client = spawn("tmux", [
      ...this.#base,
      "-C",
      "attach-session",
      "-t",
      `=${name}`,
    ]);
    let pane = "";
    let live = false;
    let block: Buffer[] | null = null;
    const waiting: ((lines: Buffer[]) => void)[] = [];

    const command = (text: string) =>
      new Promise<Buffer[]>((resolve) => {
        waiting.push(resolve);
        client.stdin.write(text + "\n");
      });

    const onLine = (line: Buffer) => {
      if (block) {
        // Flag 1 marks a reply to a command from this client.
        if (startsWith(line, "%end ") || startsWith(line, "%error ")) {
          if (line.toString("latin1").endsWith(" 1")) waiting.shift()?.(block);
          block = null;
        } else {
          block.push(line);
        }
      } else if (startsWith(line, "%begin ")) {
        block = [];
      } else if (live && startsWith(line, `%output ${pane} `)) {
        onData(unescapeOutput(line.subarray(`%output ${pane} `.length)));
      }
    };

    let buffered = Buffer.alloc(0);
    client.stdout.on("data", (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      let nl: number;
      while ((nl = buffered.indexOf(0x0a)) >= 0) {
        onLine(buffered.subarray(0, nl));
        buffered = buffered.subarray(nl + 1);
      }
    });
    client.on("exit", onClose);
    client.stdin.on("error", () => {});

    const resize = ({ cols, rows }: Size) =>
      command(`refresh-client -C ${clamp(cols, 500)}x${clamp(rows, 300)}`);

    // The replay runs through the same client as the live output, so tmux keeps the two in
    // order: output from before the replay is in it, and output after it follows it.
    const replay = async () => {
      await resize(size);
      const state = await command(
        "display-message -p '#{pane_id} #{pane_height} #{cursor_x} #{cursor_y} #{history_size} #{alternate_on} #{alternate_saved_x} #{alternate_saved_y} #{keypad_cursor_flag} #{cursor_flag} #{mouse_standard_flag} #{mouse_button_flag} #{mouse_any_flag} #{mouse_sgr_flag}'",
      );
      const [id, ...numbers] = state[0].toString().split(" ");
      const [height, cx, cy, history, alternate, mainX, mainY, ...modes] =
        numbers.map(Number);
      pane = id;
      const screen = async (flags: string) =>
        (await command(`capture-pane -p -e ${flags} -S 0 -E ${height - 1}`))
          .slice(0, height)
          .map((row) => row.toString("latin1"))
          .join("\r\n");

      // History first, joined so that the page can wrap it again at another width. Then the
      // screen at its full height, so that it fills the page's viewport exactly.
      let text = "";
      if (history > 0) {
        const lines = await command("capture-pane -p -e -J -S - -E -1");
        text += lines.map((row) => row.toString("latin1") + "\r\n").join("");
      }
      if (alternate) {
        // A full-screen program is open. Draw the shell screen under it, then switch the page
        // to its alternate screen, as the program did. The switch saves the shell's cursor place, which the program's exit restores.
        text +=
          (await screen("-a")) +
          `\x1b[${mainY + 1};${mainX + 1}H\x1b[?1049h\x1b[H`;
      }
      text += (await screen("")) + `\x1b[${cy + 1};${cx + 1}H`;
      // The modes that the program in front has set. The page's terminal starts without them.
      const codes = ["?1h", "?25h", "?1000h", "?1002h", "?1003h", "?1006h"];
      modes.forEach((on, i) => {
        if (on) text += `\x1b[${codes[i]}`;
        else if (codes[i] === "?25h") text += "\x1b[?25l";
      });
      onData(Buffer.from(text, "latin1"));
      live = true;
    };
    replay().catch(() => client.stdin.end());

    return {
      write: (data) => {
        const bytes = Buffer.from(data, "utf8");
        for (let i = 0; i < bytes.length; i += 256) {
          const hex = [...bytes.subarray(i, i + 256)]
            .map((b) => b.toString(16).padStart(2, "0"))
            .join(" ");
          command(`send-keys -H ${hex}`);
        }
      },
      // tmux knows whether the program in front asked for bracketed paste; a page that was
      // reloaded does not. So tmux does the paste.
      paste: (text) => {
        const buffer = `paste-${name}`;
        this.#run(["load-buffer", "-b", buffer, "-"], text)
          .then(() => command(`paste-buffer -p -d -b ${buffer}`))
          .catch(() => {});
      },
      resize: (next) => void resize(next),
      close: () => client.stdin.end(),
    };
  }
}
