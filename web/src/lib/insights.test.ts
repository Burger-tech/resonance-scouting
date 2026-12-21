import { describe, expect, it } from "vitest";
import { demoAiInsights } from "./demo";
import { scopeFeed } from "./events";
import { simulation } from "./practice";
import { aiOrderPatch } from "./strategy";
import { toAiInsights, toGpuStatus, toTeamSettings } from "./teamdocs";
import { TeamDocs } from "./useReports";

const now = 1_750_000_000_000;
const doc = demoAiInsights(now);

describe("AI insights", () => {
  it("accepts v1 and baseline results, including teams without generated prose", () => {
    expect(toAiInsights({ ...doc, _rev: "1-a" })).toEqual(doc);
    const fallback = { ...doc, ownTeam: null, source: "baseline", rankings: [{ ...doc.rankings[0], reason: "" }], picks: [] };
    expect(toAiInsights(fallback)).toEqual(fallback);
  });

  it("rejects unrelated, malformed or ambiguous documents", () => {
    expect(toAiInsights(undefined)).toBeNull();
    for (const change of [
      { type: "ai" }, { version: 2 }, { _id: "ai-insights-other" }, { generatedAt: "today" }, { device: "gpu" },
      { rankings: [{ ...doc.rankings[0], rank: 1.5 }] }, { rankings: [...doc.rankings, doc.rankings[0]] },
      { picks: [{ ...doc.picks[0], team: "x" }] }, { picks: [{ ...doc.picks[0], role: "captain" }] }, { notes: [null] },
    ]) expect(toAiInsights({ ...doc, ...change })).toBeNull();
  });

  it("reads the switch and drops malformed status without losing the machine", () => {
    expect(toTeamSettings({ _id: "team-settings" })?.aiInsights).toBe(false);
    expect(toTeamSettings({ _id: "team-settings", aiInsights: false })?.aiInsights).toBe(false);
    const status = { state: "waiting", message: "Busy", at: now, model: null, device: null };
    const gpu = { _id: "gpu-pc", type: "gpu", updatedAt: now };
    expect(toGpuStatus({ ...gpu, insights: status })?.insights).toEqual(status);
    expect(toGpuStatus({ ...gpu, insights: { ...status, state: "bad" } })).toMatchObject({ id: gpu._id, insights: undefined });
  });

  it("scopes changes to the chosen event, follows Parallax when unassigned and removes deletions", () => {
    const docs = new TeamDocs();
    const other = demoAiInsights(now + 1000, "2026test");
    docs.apply([doc, other].map((d) => ({ id: d._id, seq: 1, doc: d })));
    const raw = { ...simulation(now), ...docs.snapshot(), status: "live" as const };
    expect(scopeFeed(raw, doc.event).aiInsights).toEqual([doc]);
    expect(scopeFeed(raw, other.event).aiInsights).toEqual([other]);
    expect(scopeFeed(raw, "").aiInsights).toEqual([other]);
    expect(scopeFeed({ ...raw, ai: [{ ...simulation(now).ai[0]!, event: doc.event }] }, "").aiInsights).toEqual([doc]);
    const settings = toTeamSettings({ _id: "team-settings", activeEvent: doc.event });
    expect(scopeFeed({ ...raw, settings }, "").aiInsights).toEqual([]);
    docs.apply([{ id: doc._id, seq: 2, deleted: true }, { id: other._id, seq: 3, doc: { ...other, picks: null } }]);
    expect(docs.snapshot().aiInsights).toEqual([]);
  });

  it("orders by pick rank, skips our robot, retains unlisted teams and refuses stale orders", () => {
    const plan = { ...simulation(now).plan!, order: ["100", "4499", "200", "9068"] };
    const data = demoAiInsights(now, plan.event);
    data.picks.reverse().push({ team: "9068", rank: 4, role: "first", reason: "Self" });
    const patch = aiOrderPatch(plan, data, "9068");
    expect(patch({ ...plan, title: "Renamed" })).toEqual({ order: ["2240", "4499", "6391", "100", "200"] });
    expect(() => patch({ ...plan, order: ["200", "100"] })).toThrow("changed");
    expect(() => patch({ ...plan, archived: true })).toThrow("changed");
    expect(() => patch(null)).toThrow("changed");
  });
});
