import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vitest/config";
import react from "@vitejs/plugin-react";
import { docs } from "./plugins/docs.ts";
import { offline } from "./plugins/offline.ts";

const DOCS = fileURLToPath(new URL("../docs/", import.meta.url));
const agentFile = (name: string) => fileURLToPath(new URL(`../agent/${name}`, import.meta.url));

/**
 * Files served next to the dashboard, so a GPU machine fetches the exact versions that match this
 * build: the Resonance agent, the runner that drives Parallax, and the scripts that connect a
 * team's own GPU computer (connect-gpu.sh on Linux and WSL, connect-gpu.ps1 on Windows).
 */
const AGENT_FILES: Record<string, { path: string; type: string }> = {
  "resonance-agent.py": { path: agentFile("resonance_agent.py"), type: "text/x-python" },
  "parallax-runner.py": { path: agentFile("parallax_runner.py"), type: "text/x-python" },
  "fvs-engine.py": { path: agentFile("fvs_engine.py"), type: "text/x-python" },
  "insights.py": { path: agentFile("insights.py"), type: "text/x-python" },
  "insights-api.py": { path: agentFile("insights_api.py"), type: "text/x-python" },
  "insights-llm.py": { path: agentFile("insights_llm.py"), type: "text/x-python" },
  "connect-gpu.sh": { path: agentFile("connect-gpu.sh"), type: "text/x-shellscript" },
  "connect-gpu.ps1": { path: agentFile("connect-gpu.ps1"), type: "text/plain" },
  "wsl-gpu.ps1": { path: agentFile("wsl-gpu.ps1"), type: "text/plain" },
};

function agentScript(): Plugin {
  return {
    name: "resonance-agent",
    configureServer(server) {
      for (const [name, f] of Object.entries(AGENT_FILES)) {
        server.middlewares.use(`/${name}`, (_req, res) => {
          res.setHeader("Content-Type", `${f.type}; charset=utf-8`);
          res.end(readFileSync(f.path));
        });
      }
    },
    generateBundle() {
      for (const [name, f] of Object.entries(AGENT_FILES)) {
        this.emitFile({ type: "asset", fileName: name, source: readFileSync(f.path, "utf8") });
      }
    },
  };
}

// Relative base so the built dashboard can be served from any path
// (a laptop in the stands, a sub-folder, or CouchDB's own _utils-style hosting).
export default defineConfig({
  base: "./",
  // Keep shared runtime code cacheable across dashboard-only changes.
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "react", test: /node_modules[\/](react|react-dom|scheduler)[\/]/ },
            { name: "validation", test: /node_modules[\/]zod[\/]/ },
          ],
        },
      },
    },
  },
  plugins: [react(), agentScript(), docs({ dir: DOCS }), offline()],
  server: { host: true, port: 5173 },
  test: { environment: "node" },
});
