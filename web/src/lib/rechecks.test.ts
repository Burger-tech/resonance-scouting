import { describe, expect, it } from "vitest";
import { askAgain, cancelRecheck, didntPlay, rechecks, sayAbsent, toRecheck, videoRun } from "./rechecks";
import type { ReportFeed } from "./useReports";

const NOW = 1_800_000_000_000;
const feed = (requests: object, reports: object) => ({
  rechecks: [
    toRecheck({ type: "recheck", event: "2026code", matches: requests }),
    toRecheck({ type: "ai-recheck", event: "2026code", matches: reports }),
    toRecheck({ type: "recheck", event: "2025old", matches: { "9": { at: 1 } } }),
  ].filter((d) => !!d),
});

describe("matches to check again", () => {
  it("follows each request to its own result", () => {
    const requests = { "1": { at: 5, by: "Ana" }, "2": { at: 5 }, "3": { at: 5 }, "4": { at: 9 }, "5": { at: 5 }, sf1m1: { at: 5 } };
    const reports = {
      "1": { asked: 5, state: "done", at: NOW },
      "2": { asked: 5, state: "failed", at: NOW },
      "3": { asked: 5, state: "running", at: NOW },
      // Asked for again since; and a machine that never came back.
      "4": { asked: 5, state: "done", at: NOW },
      "5": { asked: 5, state: "running", at: NOW - 2 * 3_600_000 },
      "8": { asked: 5, state: "done", at: NOW },
    };
    const found = rechecks(feed(requests, reports), "2026code", NOW);
    expect(Object.fromEntries([...found].map(([m, r]) => [m, r.state]))).toEqual({ "1": "done", "2": "failed", "3": "running", "4": "waiting", "5": "waiting", sf1m1: "waiting" });
    expect(rechecks({}, "2026code", NOW).size).toBe(0);
  });
  it("ignores documents it can't read", () => {
    expect(toRecheck({ type: "recheck", event: "2026code", matches: { "1": { at: "now" } } })).toBeNull();
    expect(toRecheck({ type: "event", event: "2026code" })).toBeNull();
  });
  it("keeps what other people asked for", () => {
    const current = { matches: { "1": { at: 1, by: "Kim" } } };
    const apply = (p: ReturnType<typeof askAgain>) => (p as (c: typeof current | null) => object)(current);
    expect(apply(askAgain("2026code", ["2", "3"], "Ana", 7))).toEqual({
      type: "recheck",
      event: "2026code",
      matches: { "1": { at: 1, by: "Kim" }, "2": { at: 7, by: "Ana" }, "3": { at: 7, by: "Ana" } },
    });
    expect(apply(cancelRecheck("2026code", "1"))).toEqual({ type: "recheck", event: "2026code", matches: {} });
  });
  it("remembers robots that weren't there, beside the requests", () => {
    const apply = (p: ReturnType<typeof askAgain>, current: object | null) => (p as (c: object | null) => Record<string, unknown>)(current);
    const one = apply(sayAbsent("2026code", "16", "1410", true, "Ana", 7), { matches: { "1": { at: 1, by: "Kim" } } });
    expect(one).toEqual({ type: "recheck", event: "2026code", matches: { "1": { at: 1, by: "Kim" } }, absent: { "16/1410": { at: 7, by: "Ana" } } });
    const two = apply(sayAbsent("2026code", "31", "7737", true, "Ana", 8), one);
    const said = (doc: object) => [...didntPlay({ rechecks: [toRecheck(doc as Record<string, unknown>)!] }, "2026code")];
    expect(said(two)).toEqual(["16/1410", "31/7737"]);
    expect(said(apply(sayAbsent("2026code", "16", "1410", false, "Kim", 9), two))).toEqual(["31/7737"]);
    expect(said(apply(sayAbsent("2026code", "9", "254", true, "", 9), null))).toEqual(["9/254"]);
    // Saving merges into the document, so asking for a match must not carry an older copy of these.
    expect(apply(askAgain("2026code", ["2"], "Ana", 9), two)).not.toHaveProperty("absent");
  });
  it("knows whether a machine can do them now", () => {
    const gpu = (state: string, more = {}) => ({ gpus: [{ updatedAt: NOW, intervalS: 15, runner: { event: "2026code", state, ...more } }] }) as unknown as ReportFeed;
    expect(videoRun(gpu("running", { rechecks: true }), "2026code", NOW)).toBe("on");
    expect(videoRun(gpu("running"), "2026code", NOW)).toBe("old");
    expect(videoRun(gpu("idle", { rechecks: true }), "2026code", NOW)).toBe("off");
    expect(videoRun(gpu("running", { rechecks: true }), "2026cocc", NOW)).toBe("off");
    expect(videoRun(gpu("running", { rechecks: true }), "2026code", NOW + 600_000)).toBe("off");
  });
});
