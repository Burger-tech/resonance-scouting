import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vitest/config";
import react from "@vitejs/plugin-react";
import { docs } from "./plugins/docs.ts";
import { offline } from "./plugins/offline.ts";

const AGENT = fileURLToPath(new URL("../agent/resonance_agent.py", import.meta.url));
const AGENT_FILE = "resonance-agent.py";
const DOCS = fileURLToPath(new URL("../docs/", import.meta.url));

/**
 * Serves the Resonance agent (agent/resonance_agent.py) next to the dashboard,
 * so a GPU machine can fetch the exact version that matches this build.
 */
function agentScript(): Plugin {
  return {
    name: "resonance-agent",
    configureServer(server) {
      server.middlewares.use(`/${AGENT_FILE}`, (_req, res) => {
        res.setHeader("Content-Type", "text/x-python; charset=utf-8");
        res.end(readFileSync(AGENT));
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: AGENT_FILE, source: readFileSync(AGENT, "utf8") });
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
