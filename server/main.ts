import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import { loadAgents } from "./agents.ts";
import { Caffeinate, shouldPreventSleep } from "./caffeinate.ts";
import { Dispatcher } from "./dispatcher.ts";
import { createApp } from "./http.ts";
import { Sessions } from "./sessions.ts";
import { Store } from "./store.ts";
import { Tmux } from "./tmux.ts";

const port = Number(process.env.ZQ_PORT ?? 4500);
const dataDir =
  process.env.ZQ_DATA_DIR ?? path.join(os.homedir(), ".zenqueue");
const webDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../web/dist",
);

function loadToken(): string {
  mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, "token");
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  const token = randomBytes(24).toString("hex");
  writeFileSync(file, token + "\n", { mode: 0o600 });
  return token;
}

const token = loadToken();
const store = new Store(dataDir);
const tmux = new Tmux(process.env.ZQ_TMUX_SOCKET ?? "zenqueue", dataDir);
const sessions = new Sessions({
  store,
  tmux,
  agents: loadAgents(dataDir),
  dataDir,
  binDir: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../bin"),
});
const settingsFile = path.join(dataDir, "settings.json");
const dispatcher = new Dispatcher({
  store,
  sessions,
  dataDir,
  settings: existsSync(settingsFile)
    ? JSON.parse(readFileSync(settingsFile, "utf8"))
    : {},
});
const caffeinate = new Caffeinate();
const syncSleep = () =>
  caffeinate.sync(
    shouldPreventSleep(store.getSettings().preventSleep, store.listTasks()),
  );
const server = createApp({
  store,
  sessions,
  dispatcher,
  tmux,
  token,
  webDir,
  onSettingsChange: syncSleep,
});

sessions.readSavedReports();
dispatcher.restored(await sessions.restore());
const pass = () =>
  dispatcher
    .tick()
    .then(syncSleep)
    .catch((error) => console.error("dispatcher:", error));
await pass();
setInterval(pass, 2000).unref();

server.listen(port, "127.0.0.1", () => {
  writeFileSync(path.join(dataDir, "port"), String(port));
  sessions.readSavedReports();
  console.log(`ZenQueue:    http://127.0.0.1:${port}/#token=${token}`);
  console.log(`data folder: ${dataDir}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    caffeinate.stop();
    server.close();
    server.closeAllConnections();
    store.close();
    process.exit(0);
  });
}
