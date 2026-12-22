import { describe, expect, it } from "vitest";
import { toMatchReport } from "./couch";
import {
  blankForm,
  buildDoc,
  flushOutbox,
  formStarted,
  joinProblems,
  problemsOf,
  loadOutbox,
  matchId,
  nextMatch,
  reportId,
  saveOutbox,
  validate,
  type KeyValueStore,
  type MatchDoc,
  type OutboxDoc,
  type OutboxEntry,
} from "./scout";
import { NORMAL_STATUS } from "./types";

const store = (): KeyValueStore => {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
};

const filled = { ...blankForm("Avery", "12"), robotNumber: "9068", auto: 4, teleop: 5, text: "  fast cycles " };

describe("scout form", () => {
  it("requires match, team, both ratings and a name", () => {
    expect(Object.keys(validate(blankForm()))).toEqual(["matchNumber", "robotNumber", "auto", "teleop", "scouterName"]);
    expect(validate(filled)).toEqual({});
    expect(validate({ ...filled, robotNumber: "90a" }).robotNumber).toMatch(/digits/);
  });

  it("builds the same document shape the tablet writes", () => {
    const doc = buildDoc(filled, "9068", 1_750_000_000_000, "abc123");
    expect(doc).toEqual({
      _id: "m-12-9068-1750000000000-abc123",
      type: "match",
      source: "web",
      matchNumber: "12",
      scouterName: "Avery",
      scoutingTeam: "9068",
      robotNumber: "9068",
      autoPerformance: "4",
      pointScoring: "5",
      special: NORMAL_STATUS,
      text: "fast cycles",
      timestamp: 1_750_000_000_000,
    });
    // Leading zeros go, so the report joins the team's others.
    expect(buildDoc({ ...filled, robotNumber: "09068", matchNumber: "012" }, "9068", 1, "a")).toMatchObject({ robotNumber: "9068", matchNumber: "12", _id: "m-12-9068-1-a" });
    // ...and the dashboard reads it back as a report.
    expect(toMatchReport(doc as unknown as Record<string, unknown>)).toMatchObject({ robotNumber: "9068", pointScoring: "5" });
  });

  it("makes URL-safe ids", () => {
    expect(reportId("SF 2-1", "254", 1, "ff")).toBe("m-SF_2_1-254-1-ff");
    expect(reportId("12", "9068", 5)).toMatch(/^m-12-9068-5-[0-9a-f]{6}$/);
  });

  it("steps to the next numeric match", () => {
    expect(nextMatch("12")).toBe("13");
    expect(nextMatch("SF1")).toBe("SF1");
  });
});

describe("outbox", () => {
  const doc = (n: number): MatchDoc => buildDoc({ ...filled, robotNumber: String(n) }, "9068", n, "aa");
  const a: OutboxEntry = { target: "db-a", doc: doc(1) };
  const b: OutboxEntry = { target: "db-a", doc: doc(2) };
  const other: OutboxEntry = { target: "db-b", doc: doc(3) };

  it("persists entries and ignores junk", () => {
    const s = store();
    saveOutbox(s, [a, other]);
    expect(loadOutbox(s)).toEqual([a, other]);
    s.setItem("resonance.outbox", "{not json");
    expect(loadOutbox(s)).toEqual([]);
    s.setItem("resonance.outbox", JSON.stringify([{ nope: 1 }, a]));
    expect(loadOutbox(s)).toEqual([a]);
  });

  it("sends only the current target's reports", async () => {
    const put: OutboxDoc[] = [];
    const r = await flushOutbox([a, other, b], "db-a", async (d) => void put.push(d));
    expect(put.map((d) => d._id)).toEqual([a.doc._id, b.doc._id]);
    expect(r.left).toEqual([other]);
    expect(r.error).toBeNull();
  });

  it("sends the rest when the database refuses just one report", async () => {
    const c: OutboxEntry = { target: "db-a", doc: doc(4) };
    const r = await flushOutbox([a, b, c], "db-a", async (d) => {
      if (d._id === a.doc._id) throw Object.assign(new Error("Document too large"), { status: 413 });
    });
    expect(r.sent.map((d) => d._id)).toEqual([b.doc._id, c.doc._id]);
    expect(r.left).toEqual([a]);
    expect((r.error as Error).message).toBe("Document too large");
  });

  it("stops at the first failure and keeps the rest", async () => {
    const r = await flushOutbox([a, b], "db-a", async () => {
      throw Object.assign(new Error("offline"), { status: undefined });
    });
    expect(r.sent).toEqual([]);
    expect(r.left).toEqual([a, b]);
    expect((r.error as Error).message).toBe("offline");
  });

  it("treats a conflict as already saved", async () => {
    const r = await flushOutbox([a], "db-a", async () => {
      throw Object.assign(new Error("Document update conflict."), { status: 409 });
    });
    expect(r.sent).toEqual([a.doc]);
    expect(r.left).toEqual([]);
  });
});

describe("typed matches and drafts", () => {
  it("stores matches as schedules have them", () => {
    expect(["007", " 12 ", "SF1M1", "f1m2", "Practice"].map(matchId)).toEqual(["7", "12", "sf1m1", "f1m2", "Practice"]);
    expect(buildDoc({ ...blankForm("Ana", "SF2M1"), robotNumber: "254" }, "9068", 1).matchNumber).toBe("sf2m1");
  });
  it("keeps a draft once something about the robot is recorded", () => {
    const blank = { ...blankForm("Ana", "3"), robotNumber: "254" };
    expect(formStarted(blank)).toBe(false);
    expect(formStarted({ ...blank, answers: { Fuel: "" } })).toBe(false);
    for (const change of [{ auto: 1 }, { text: "Fast" }, { special: "Tipped Over" }, { answers: { Fuel: "3" } }])
      expect(formStarted({ ...blank, ...change })).toBe(true);
  });
});

describe("robot status", () => {
  it("keeps several problems in one status and reads defense apart from them", () => {
    const special = joinProblems(["Tipped Over", "Lost Connection / Died"]);
    expect(problemsOf(special)).toEqual(["Tipped Over", "Lost Connection / Died"]);
    expect(joinProblems([])).toBe(NORMAL_STATUS);
    expect(problemsOf("Played Heavy Defense")).toEqual([]);
    const doc = buildDoc({ ...blankForm("Ana", "1"), robotNumber: "7", auto: 3, teleop: 3, special, defense: true }, "9068", 10, "aaa");
    expect(doc.defense).toBe(true);
    expect(toMatchReport(doc as unknown as Record<string, unknown>)).toMatchObject({ special, defense: true });
    expect(buildDoc({ ...blankForm("Ana", "1"), robotNumber: "7", auto: 3, teleop: 3 }, "9068", 10, "aaa").defense).toBeUndefined();
  });
  it("reads an older defense report as a normal match with defense", () => {
    expect(toMatchReport({ _id: "m", type: "match", matchNumber: "1", robotNumber: "7", special: "Played Heavy Defense" })).toMatchObject({
      special: NORMAL_STATUS,
      defense: true,
    });
  });
});
