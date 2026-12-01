import type { IncomingMessage, Server } from "node:http";
import { WebSocketServer } from "ws";
import { tmuxName, type Sessions } from "./sessions.ts";
import type { Tmux } from "./tmux.ts";

/**
 * The terminal stream: one WebSocket per open terminal view, at /api/sessions/<id>/terminal.
 * Page to server: JSON, {t:"in",d} for keys, {t:"paste",d}, {t:"size",cols,rows}.
 * Server to page: terminal bytes.
 * `allowed` must throw for a request that may not reach a shell.
 */
export function attachTerminals(
  server: Server,
  sessions: Sessions,
  tmux: Tmux,
  allowed: (req: IncomingMessage, url: URL) => void,
): void {
  const sockets = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const id = Number(
      /^\/api\/sessions\/(\d+)\/terminal$/.exec(url.pathname)?.[1],
    );
    try {
      allowed(req, url);
      if (!sessions.has(id)) throw new Error("no such session");
    } catch {
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => {
      const connection = tmux.connect(
        tmuxName(id),
        {
          cols: Number(url.searchParams.get("cols")),
          rows: Number(url.searchParams.get("rows")),
        },
        (bytes) => ws.readyState === ws.OPEN && ws.send(bytes),
        () => ws.close(),
      );
      ws.on("message", (raw) => {
        let message: { t?: string; d?: unknown; cols?: number; rows?: number };
        try {
          message = JSON.parse(String(raw));
        } catch {
          return;
        }
        if (message.t === "in" && typeof message.d === "string")
          connection.write(message.d);
        if (message.t === "paste" && typeof message.d === "string")
          connection.paste(message.d);
        if (message.t === "size")
          connection.resize({
            cols: Number(message.cols),
            rows: Number(message.rows),
          });
      });
      ws.on("close", () => connection.close());
    });
  });
}
