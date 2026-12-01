import { useEffect, useRef } from "react";
import { Terminal as Xterm, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { terminalAddress } from "./api.ts";

export type Theme = "dark" | "light";

const TERMINAL_THEMES: Record<Theme, ITheme> = {
  dark: { background: "#16181d", foreground: "#d7dae0" },
  light: {
    background: "#ede5d6",
    foreground: "#183530",
    cursor: "#317061",
    cursorAccent: "#f5f0e5",
    selectionBackground: "rgba(49, 112, 97, 0.24)",
    black: "#183530",
    red: "#b93f49",
    green: "#2e7c56",
    yellow: "#9c6311",
    blue: "#29607a",
    magenta: "#784896",
    cyan: "#287166",
    white: "#526861",
    brightBlack: "#6d7d76",
    brightRed: "#cc4b55",
    brightGreen: "#388e64",
    brightYellow: "#b07419",
    brightBlue: "#367491",
    brightMagenta: "#8b58ab",
    brightCyan: "#348578",
    brightWhite: "#183530",
  },
};

/** The real terminal of one session. The page owns scrollback and selection. */
export function Terminal({
  sessionId,
  theme,
}: {
  sessionId: number;
  theme: Theme;
}) {
  const host = useRef<HTMLDivElement>(null);
  const termRef = useRef<Xterm | null>(null);
  const themeRef = useRef<Theme>(theme);
  themeRef.current = theme;

  useEffect(() => {
    const element = host.current!;
    const term = new Xterm({
      scrollback: 20000,
      fontSize: 13,
      fontFamily: "ui-monospace, Menlo, monospace",
      theme: TERMINAL_THEMES[themeRef.current],
    });
    termRef.current = term;
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(element);
    fit.fit();
    term.focus();

    let socket: WebSocket | undefined;
    let retry = 0;
    let disposed = false;
    const send = (message: object) => {
      if (socket?.readyState === WebSocket.OPEN)
        socket.send(JSON.stringify(message));
    };

    const connect = () => {
      socket = new WebSocket(terminalAddress(sessionId, term.cols, term.rows));
      socket.binaryType = "arraybuffer";
      // The server replays history and screen on every connection. The old screen stays
      // visible until the replay arrives, so a server restart does not blank the terminal.
      let first = true;
      socket.onmessage = (event) => {
        if (first) term.reset();
        first = false;
        term.write(new Uint8Array(event.data));
      };
      // After a server restart, the page reconnects by itself.
      socket.onclose = () => {
        if (!disposed) retry = window.setTimeout(connect, 1000);
      };
    };
    connect();

    term.onData((data) => send({ t: "in", d: data }));
    term.onResize(({ cols, rows }) => send({ t: "size", cols, rows }));
    // tmux does the paste, because only tmux knows whether the program in front asked for
    // bracketed paste after the page was reloaded.
    const paste = (event: ClipboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      send({ t: "paste", d: event.clipboardData?.getData("text/plain") ?? "" });
    };
    element.addEventListener("paste", paste, true);
    const observer = new ResizeObserver(() => fit.fit());
    observer.observe(element);

    return () => {
      disposed = true;
      termRef.current = null;
      window.clearTimeout(retry);
      observer.disconnect();
      element.removeEventListener("paste", paste, true);
      socket?.close();
      term.dispose();
    };
  }, [sessionId]);

  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.theme = TERMINAL_THEMES[theme];
    }
  }, [theme]);

  return <div className="terminal" ref={host} />;
}
