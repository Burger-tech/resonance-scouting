import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { serviceWorker } from "./offline";

const SCOPE = "https://scout.example.org/";

/** Runs sw.js against fake caches and a fake network. */
function boot(files: Record<string, string>, net: (url: string) => Promise<Response>) {
  const stores = new Map<string, Map<string, Response>>();
  type Req = { url: string } | string;
  const key = (r: Req) => {
    const u = new URL(typeof r === "string" ? r : r.url, SCOPE);
    u.search = "";
    return u.href;
  };
  const open = async (name: string) => {
    const m = stores.get(name) ?? new Map<string, Response>();
    stores.set(name, m);
    const fetchInto = async (r: Req) => {
      const res = await net(key(r));
      if (!res.ok) throw new TypeError(`bad response ${res.status}`);
      m.set(key(r), res);
    };
    return {
      match: async (r: Req) => m.get(key(r))?.clone(),
      put: async (r: Req, res: Response) => void m.set(key(r), res),
      add: fetchInto,
      addAll: async (rs: (Req)[]) => {
        for (const r of rs) await fetchInto(r);
      },
    };
  };
  const listeners: Record<string, (e: unknown) => void> = {};
  const self = {
    registration: { scope: SCOPE },
    addEventListener: (type: string, fn: (e: unknown) => void) => (listeners[type] = fn),
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  const src = serviceWorker(new Map(Object.entries(files)), readFileSync(new URL("./sw-template.js", import.meta.url), "utf8"));
  runInNewContext(src, {
    self,
    caches: { open, keys: async () => [...stores.keys()], delete: async (k: string) => stores.delete(k) },
    fetch: (r: Req) => net(key(r)),
    // Like a worker's own Request: relative to where sw.js is served.
    Request: function (url: string, init?: object) {
      return { url: new URL(url, SCOPE).href, ...init };
    },
    Response,
    URL,
    setTimeout,
    Promise,
  });
  const lifecycle = async (type: string) => {
    let wait: Promise<unknown> = Promise.resolve();
    listeners[type]!({ waitUntil: (p: Promise<unknown>) => (wait = p) });
    await wait;
  };
  /** What the page gets for a request: the worker's answer, or undefined when it lets the browser handle it. */
  const get = async (path: string, mode: "navigate" | "cors" = "cors"): Promise<Response | undefined> => {
    let answer: Promise<Response> | undefined;
    const request = { url: new URL(path, SCOPE).href, method: "GET", mode };
    listeners.fetch!({ request, respondWith: (p: Promise<Response>) => (answer = p) });
    return answer;
  };
  return { stores, lifecycle, get };
}

const files = {
  "index.html": "<html>app</html>",
  "assets/index-abc.js": "js",
  "favicon.svg": "<svg/>",
  "docs/index.html": "<html>docs</html>",
  "resonance-agent.py": "print()",
  "insights.py": "print()",
  "insights-llm.py": "print()",
};

describe("offline service worker", () => {
  it("saves the app's files, but not the GPU agent", () => {
    const src = serviceWorker(new Map(Object.entries(files)), "const V = __VERSION__; const S = __SHELL__;");
    const shell = JSON.parse(src.match(/const S = (\[.*\]);/)![1]!);
    expect(shell).toEqual(["assets/index-abc.js", "docs/index.html", "favicon.svg", "index.html"]);
    // A new build (different contents) gets a new cache.
    const other = serviceWorker(new Map(Object.entries({ ...files, "assets/index-abc.js": "js2" })), "const V = __VERSION__;");
    expect(other).not.toBe(serviceWorker(new Map(Object.entries(files)), "const V = __VERSION__;"));
  });

  it("opens the dashboard offline, and keeps live data out of the cache", async () => {
    let online = true;
    const served = { ...files, "config.json": '{"mode":"hosted"}' } as Record<string, string>;
    const sw = boot(files, async (url) => {
      if (!online) throw new TypeError("Failed to fetch");
      const path = url.slice(SCOPE.length) || "index.html"; // the server answers / with the dashboard
      return path in served ? new Response(served[path]) : new Response("nope", { status: 404 });
    });
    await sw.lifecycle("install");
    await sw.lifecycle("activate");
    const [cache] = [...sw.stores.values()];
    expect([...cache!.keys()].map((k) => k.slice(SCOPE.length)).sort()).toEqual(["assets/index-abc.js", "config.json", "docs/index.html", "favicon.svg", "index.html"]);

    online = false;
    expect(await (await sw.get("", "navigate"))!.text()).toBe("<html>app</html>");
    expect(await (await sw.get("index.html?x=1", "navigate"))!.text()).toBe("<html>app</html>");
    expect(await (await sw.get("assets/index-abc.js"))!.text()).toBe("js");
    expect(await (await sw.get("config.json"))!.text()).toBe('{"mode":"hosted"}');
    expect(await (await sw.get("docs/", "navigate"))!.text()).toBe("<html>docs</html>");
    expect(await (await sw.get("docs", "navigate"))!.text()).toBe("<html>docs</html>");
    // A page that was never saved says so, with a way back to the dashboard.
    const missing = (await sw.get("docs/never.html", "navigate"))!;
    expect(missing.status).toBe(503);
    expect(await missing.text()).toContain("open the dashboard");
    // Reports and the database go straight to the network.
    expect(await sw.get("couchdb/scouting/_changes")).toBeUndefined();
    expect(await sw.get("resonance-agent.py")).toBeUndefined();
    expect(await sw.get("insights.py")).toBeUndefined();
    expect(await sw.get("insights-llm.py")).toBeUndefined();
    expect(await sw.get("https://db.example.org/team-1/_changes")).toBeUndefined();
  });

  it("prefers the network for pages and settings, so updates arrive", async () => {
    let version = "1";
    const sw = boot(files, async (url) => {
      const path = url.slice(SCOPE.length) || "index.html"; // the server answers / with the dashboard
      if (path === "config.json") return new Response(`{"v":${version}}`);
      return new Response(path in files ? files[path as keyof typeof files] : "", { status: path in files ? 200 : 404 });
    });
    await sw.lifecycle("install");
    version = "2";
    expect(await (await sw.get("config.json"))!.text()).toBe('{"v":2}');
  });

  it("an install with no config.json (development) still works", async () => {
    const sw = boot(files, async (url) => {
      const path = url.slice(SCOPE.length) || "index.html"; // the server answers / with the dashboard
      return path in files ? new Response(files[path as keyof typeof files]) : new Response("", { status: 404 });
    });
    await sw.lifecycle("install");
    expect(await (await sw.get("", "navigate"))!.text()).toBe("<html>app</html>");
  });
});
