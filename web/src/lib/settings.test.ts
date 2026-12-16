import { afterEach, describe, expect, it, vi } from "vitest";
import { loadSettings } from "./settings";
import type { AppConfig } from "./config";

const local: AppConfig = { mode: "local", authUrl: "", couchUrl: "", db: "scouting", teamNumber: "" };

describe("first visit", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("only previews sample data on a fresh local install without a server", () => {
    vi.stubGlobal("localStorage", { getItem: () => null });
    expect(loadSettings(local).source).toBe("demo");
    expect(loadSettings({ ...local, mode: "hosted" }).source).toBe("couch");
    expect(loadSettings({ ...local, couchUrl: "/couchdb" }).source).toBe("couch");
  });

  it("remembers leaving demo mode even before connecting a database", () => {
    vi.stubGlobal("localStorage", { getItem: () => JSON.stringify({ source: "couch", url: "" }) });
    expect(loadSettings(local).source).toBe("couch");
  });
});
