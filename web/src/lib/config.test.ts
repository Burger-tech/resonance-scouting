import { describe, expect, it } from "vitest";
import { mergeConfig, type AppConfig } from "./config";
import { serverUrl } from "./couch";

const base: AppConfig = { mode: "local", couchUrl: "", authUrl: "", db: "scouting", teamNumber: "" };

describe("mergeConfig", () => {
  it("applies config.json over build defaults", () => {
    expect(mergeConfig(base, { mode: "hosted", couchUrl: "https://db.example", authUrl: "https://auth.example" })).toEqual({
      ...base,
      mode: "hosted",
      couchUrl: "https://db.example",
      authUrl: "https://auth.example",
    });
  });
  it("ignores junk", () => {
    expect(mergeConfig(base, { mode: "evil", db: 5 })).toEqual(base);
    expect(mergeConfig(base, null)).toEqual(base);
  });
});

describe("serverUrl", () => {
  it("trims trailing slashes", () => {
    expect(serverUrl("https://db.example///")).toBe("https://db.example");
  });
  it("adds http:// to an address typed without one", () => {
    expect(serverUrl("192.168.1.5:5984")).toBe("http://192.168.1.5:5984");
    expect(serverUrl(" stands.local:5984/ ")).toBe("http://stands.local:5984");
    expect(serverUrl("HTTPS://db.example")).toBe("HTTPS://db.example");
    expect(serverUrl("")).toBe("");
  });
});
