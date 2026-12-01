import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const serverPort = Number(process.env.ZQ_PORT ?? 4500);

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 4501,
    proxy: { "/api": `http://127.0.0.1:${serverPort}` },
  },
  build: { outDir: "dist", emptyOutDir: true },
});
