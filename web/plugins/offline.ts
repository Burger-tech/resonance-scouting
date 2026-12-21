import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { Plugin } from "vite";

const TEMPLATE = new URL("./sw-template.js", import.meta.url);
/** Not saved for offline use (the service worker passes these straight to the network too). */
const SKIP = [/^resonance-agent\.py$/, /^parallax-runner\.py$/, /^insights(-llm)?\.py$/, /^connect-gpu\.(sh|ps1)$/, /^config\.json$/, /^sw\.js$/, /\.map$/];

function walk(dir: string): string[] {
  let out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    out = statSync(full).isDirectory() ? out.concat(walk(full)) : out.concat(full);
  }
  return out;
}

/** The service worker's source for these files (path → contents), versioned by their contents. */
export function serviceWorker(files: Map<string, string | Uint8Array>, template = readFileSync(TEMPLATE, "utf8")): string {
  const shell = [...files.keys()].filter((f) => !SKIP.some((re) => re.test(f))).sort();
  const hash = createHash("sha256");
  for (const f of shell) hash.update(f).update("\0").update(files.get(f)!).update("\0");
  hash.update(template);
  return template.replace("__VERSION__", JSON.stringify(hash.digest("hex").slice(0, 16))).replace("__SHELL__", JSON.stringify(shell));
}

/** Writes sw.js, listing every file of the build (and public/) so the dashboard opens offline. */
export function offline(): Plugin {
  let publicDir = "";
  return {
    name: "resonance-offline",
    apply: "build",
    enforce: "post",
    configResolved(config) {
      publicDir = config.publicDir;
    },
    generateBundle(_options, bundle) {
      const files = new Map<string, string | Uint8Array>();
      for (const [name, out] of Object.entries(bundle)) files.set(name, out.type === "chunk" ? out.code : out.source);
      if (publicDir) {
        for (const full of walk(publicDir)) files.set(relative(publicDir, full).split("\\").join("/"), readFileSync(full));
      }
      this.emitFile({ type: "asset", fileName: "sw.js", source: serviceWorker(files) });
    },
  };
}
