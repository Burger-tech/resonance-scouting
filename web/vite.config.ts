import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Relative base so the built dashboard can be served from any path
// (a laptop in the stands, a sub-folder, or CouchDB's own _utils-style hosting).
export default defineConfig({
  base: "./",
  plugins: [react()],
  server: { host: true, port: 5173 },
  test: { environment: "node" },
});
