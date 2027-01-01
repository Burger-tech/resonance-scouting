// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { App } from "../App";
import { get, clear } from "idb-keyval";
import { clearMemoryCache } from "../lib/cache";
import { saveTbaKey } from "../lib/tba";
import type { ReportFeed } from "../lib/useReports";

let root: Root;
const config = { mode: "local" as const, couchUrl: "/couchdb", db: "test", authUrl: "", teamNumber: "9068" };
const teams = ["1", "2", "3", "4", "5", "9068"];
const docs = [
  { _id: "team-settings", activeEvent: "2026test", aiInsights: true, aiInsightsSetup: "cloud", gpuSource: "cloud" },
  {
    _id: "event-2026test",
    type: "event",
    event: "2026test",
    roster: teams,
    schedule: [
      { match: "1", teams },
      { match: "2", teams: [...teams].reverse() },
    ],
    shifts: [{ from: 1, to: 2, names: ["Ana", "", "", "", "", ""] }],
    fields: [{ form: "match", kind: "number", label: "Fuel" }],
  },
  {
    _id: "m-10-7-1000-ab",
    _rev: "1-a",
    type: "match",
    event: "2026test",
    matchNumber: "10",
    robotNumber: "7",
    autoPerformance: "2",
    pointScoring: "4",
    scouterName: "Ana",
    timestamp: 1000,
    answers: { Fuel: "12" },
  },
  {
    _id: "m-11-5-900-cd",
    _rev: "2-b",
    type: "removed-match",
    removed: { by: "Kim", at: 2000 },
    event: "2026test",
    matchNumber: "11",
    robotNumber: "5",
    autoPerformance: "1",
    pointScoring: "1",
    scouterName: "Joke",
    timestamp: 900,
  },
  { _id: "event-2025old", type: "event", event: "2025old" },
  { _id: "pick-2026test-1", type: "pick", team: "1", event: "2026test", favorite: true, note: "Reliable" },
  {
    _id: "gpu-server", type: "gpu", role: "coordinator", updatedAt: Date.now(),
    runner: { id: "server", state: "idle", event: "2026test", limits: { gpus: ["default"], maxPods: 1, maxHours: 6 } },
  },
];
const writes: Record<string, unknown>[] = [];
async function go(name: string) {
  await act(async () => {
    history.replaceState(null, "", "#/" + name);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
}
async function click(text: string) {
  const button = Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === text);
  expect(button, text).toBeDefined();
  await act(async () => button!.click());
}
const input = (selector: string) => document.querySelector<HTMLInputElement>(selector)!;
/** The pick list as shown, one group or all of them. */
const listed = (group = "") => Array.from(document.querySelectorAll(`[data-group${group && `="${group}"`}] .pick-row .team-num`)).map((a) => a.textContent);
const press = (team: string | null | undefined, key: string) =>
  act(async () => document.querySelector(`[data-team="${team}"] .pick-grip`)!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      if (url.includes("feed=longpoll")) return new Promise(() => {});
      if (init.method === "PUT") {
        const doc = JSON.parse(String(init.body));
        writes.push(doc);
        // As CouchDB answers: anything less doesn't count as saved (see putDoc).
        return Response.json({ ok: true, id: doc._id, rev: "1-a" });
      }
      if (url.includes("_changes")) return Response.json({ last_seq: 5, results: docs.map((doc, i) => ({ id: doc._id, seq: i, doc })) });
      return Response.json(docs.find((d) => url.endsWith(d._id)) ?? {});
    }),
  );
  writes.length = 0;
  localStorage.clear();
  localStorage.setItem("resonance.scoutName", "Ana");
  history.replaceState(null, "", "#/events");
  document.body.innerHTML = '<div id="app"></div>';
  root = createRoot(document.getElementById("app")!);
  await act(async () => root.render(<App config={config} />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  await clear();
  clearMemoryCache();
  vi.unstubAllGlobals();
});
it("restores a draft, saves the assignment and advances to the next station", async () => {
  await go("scout");
  expect(input("#scout-robotNumber").value).toBe("1");
  await act(async () => {
    input("#scout-auto").click();
    input("#scout-teleop").click();
  });
  await go("strategy");
  await go("scout");
  expect(input("#scout-auto").checked).toBe(true);
  await click("Save report");
  expect(writes[0]).toMatchObject({ type: "match", event: "2026test", robotNumber: "1" });
  expect(input("#scout-robotNumber").value).toBe("9068");
});
it("suggests afresh on each visit until something is recorded, and keeps a prefilled match and team", async () => {
  const drafts = () => Object.keys(localStorage).filter((k) => k.startsWith("draft:"));
  await go("scout?match=2&team=3");
  expect(input("#scout-matchNumber").value).toBe("2");
  await go("events");
  expect(drafts()).toEqual([]);
  await go("scout?match=2&team=3");
  await act(async () => {
    input("#scout-auto").click();
    input("#scout-teleop").click();
  });
  expect(drafts()).toHaveLength(1);
  await click("Save report");
  expect(drafts()).toEqual([]);
  await go("events");
  await go("scout?match=2&team=3");
  expect(input("#scout-matchNumber").value).toBe("2");
  expect(input("#scout-robotNumber").value).toBe("3");
  // A blank form an older version left behind doesn't replace the prefill either.
  await go("events");
  const scope = JSON.stringify(["couch", "/couchdb", "test", "", ""]);
  const key = "draft:" + JSON.stringify([scope, "2026test", "match-" + JSON.stringify({ match: "1", team: "4" })]);
  localStorage.setItem(key, JSON.stringify({ matchNumber: "9", robotNumber: "", auto: null, teleop: null, special: "None / Normal Operation", text: "", scouterName: "Ana" }));
  await go("scout?match=1&team=4");
  expect(input("#scout-matchNumber").value).toBe("1");
  expect(input("#scout-robotNumber").value).toBe("4");
});
it("shares strategy changes, keeps practice in memory and can present briefings", async () => {
  await go("strategy");
  await act(async () => input('[aria-label="Favorite 1"]').click());
  expect(writes[0]).toMatchObject({ event: "2026test", favorite: false });
  await go("events");
  await click("Start practice");
  await go("strategy");
  await go("strategy/match");
  expect(document.body.textContent).toContain("Could their autos collide?");
  await click("Present");
  expect(document.body.classList.contains("projector")).toBe(true);
  await click("Exit presentation");
  await go("scout");
  await act(async () => {
    input("#scout-auto").click();
    input("#scout-teleop").click();
  });
  await click("Save report");
  expect(document.body.textContent).toContain("Saved");
  expect(writes.length).toBe(1);
});
it("updates the active event from The Blue Alliance with the key saved in this browser", async () => {
  const button = () => Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Update from TBA");
  expect(button()).toBeUndefined();
  const alliances = { red: { team_keys: ["frc1", "frc2", "frc3"] }, blue: { team_keys: ["frc4", "frc5", "frc9068"] } };
  const real = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (!String(url).startsWith("https://www.thebluealliance.com/")) return real(url, init);
    expect(new Headers(init!.headers).get("X-TBA-Auth-Key")).toBe("saved");
    return Response.json(
      String(url).endsWith("teams/simple") ? [{ key: "frc1" }] : [{ key: "2026test_qm3", comp_level: "qm", match_number: 3, alliances }],
    );
  });
  await act(async () => saveTbaKey("saved"));
  await click("Update from TBA");
  expect(document.body.textContent).toContain("6 teams and 1 match imported.");
  expect(writes).toHaveLength(1);
  // Shifts and questions already in the plan stay.
  expect(writes[0]).toMatchObject({ _id: "event-2026test", schedule: [{ match: "3" }], shifts: docs[1]!.shifts });
  await act(async () => saveTbaKey(""));
});
it("opens the event that was just added, and says what was left out", async () => {
  await act(async () => saveTbaKey("test-key"));
  const answer = vi.mocked(fetch).getMockImplementation()!;
  const alliances = { red: { team_keys: ["frc1", "frc2", "frc3"] }, blue: { team_keys: ["frc4", "frc5", "frc9068"] } };
  const game = { comp_level: "qm", set_number: 1, alliances };
  // The next long poll brings back what was written, as CouchDB would.
  let arrive = () => {};
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    const path = String(url);
    if (path.includes("matches/simple"))
      return Response.json([
        { ...game, key: "2026new_qm1", match_number: 1 },
        { ...game, key: "2026new_qm2", match_number: 2, alliances: { ...alliances, red: { team_keys: ["frc1", "frc2", "frc3B"] } } },
      ]);
    if (path.includes("teams/simple")) return Response.json(teams.map((t) => ({ key: "frc" + t })));
    if (path.includes("feed=longpoll") && !path.includes("since=6"))
      return new Promise((resolve) => {
        arrive = () => resolve(Response.json({ last_seq: 6, results: writes.map((doc) => ({ id: doc._id, seq: 6, doc })) }));
      });
    return answer(url, init);
  });
  await act(async () => root.unmount());
  root = createRoot(document.getElementById("app")!);
  await act(async () => root.render(<App config={config} />));
  await go("events/add");
  const key = input('.add-event input[placeholder="2026cocc"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(key, "2026new");
    key.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Import and activate");
  await act(async () => new Promise((r) => setTimeout(r, 30)));
  expect(writes.map((w) => w._id)).toEqual(["event-2026new", "team-settings"]);
  await act(async () => arrive());
  await act(async () => new Promise((r) => setTimeout(r, 30)));
  expect(location.hash).toBe("#/events");
  expect(document.querySelector(".add-event")).toBeNull();
  expect(document.querySelector(".event-title h2")?.textContent).toBe("2026new");
  expect(document.querySelector('[role="status"].work-message')?.textContent).toBe(
    "Event activated. 6 teams and 1 match imported. 1 match left out: the lineup isn't six plain team numbers. Tablets will update on their next sync.",
  );
  // It's news once.
  await go("teams");
  await go("events");
  expect(document.querySelector(".work-message")).toBeNull();
  await act(async () => saveTbaKey(""));
});
it("puts the next unplayed match's teams first in the pits, going by the official results", async () => {
  const real = vi.mocked(fetch).getMockImplementation()!;
  const alliances = { red: { team_keys: ["frc1", "frc2", "frc3"], score: 40 }, blue: { team_keys: ["frc4", "frc5", "frc9068"], score: 50 } };
  // Nobody scouted match 1, but it has a score.
  vi.mocked(fetch).mockImplementation(async (url, init) =>
    String(url).startsWith("https://www.thebluealliance.com/")
      ? Response.json(String(url).includes("/matches") ? [{ key: "2026test_qm1", comp_level: "qm", match_number: 1, alliances }] : null)
      : real(url, init),
  );
  await go("pit");
  const soon = () => document.querySelector(".pit-page section")!;
  expect(soon().textContent).toContain("Before your next match, Q1");
  await act(async () => saveTbaKey("saved"));
  await vi.waitFor(() => act(async () => expect(soon().textContent).toContain("Before your next match, Q2")));
  expect(Array.from(soon().querySelectorAll(".pit-side"), (e) => e.textContent)).toEqual(["With you", "With you", "Against you", "Against you", "Against you"]);
  await act(async () => saveTbaKey(""));
});
it("averages the event's number questions on a team's page", async () => {
  await go("teams/7");
  const card = Array.from(document.querySelectorAll(".team-card dl > div")).find((r) => r.textContent?.startsWith("Fuel"));
  expect(card?.textContent).toBe("Fuel Average of 1 match12.0");
});
it("compares the pick list's top teams", async () => {
  await click("Start practice");
  await go("strategy");
  const before = listed().slice(0, 3);
  await press(listed()[3], "ArrowUp");
  const top = listed().slice(0, 3);
  expect(top).not.toEqual(before);
  await go("strategy/compare");
  await click("Top 3 available");
  expect(Array.from(document.querySelectorAll(".compare-table thead .team-num")).map((a) => a.textContent)).toEqual(top);
});
it("names teams, finds them by name and sorts without column headings", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const report = (team: string, rating: string) => ({ ...docs[2]!, _id: "m-1-" + team, robotNumber: team, matchNumber: "1", autoPerformance: rating, pointScoring: rating });
  const all = [...docs, report("1", "5"), report("2", "1")];
  const answer = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) =>
    String(url).includes("team_events")
      ? Response.json([{ team: 1, team_name: "The Juggernauts", epa: { total_points: 9 } }, { team: 2, team_name: "Tigers", epa: { total_points: 60 } }])
      : String(url).includes("_changes") && !String(url).includes("feed=longpoll")
        ? Response.json({ last_seq: 5, results: all.map((doc, i) => ({ id: doc._id, seq: i, doc })) })
        : answer(url, init),
  );
  await act(async () => root.unmount());
  root = createRoot(document.getElementById("app")!);
  await act(async () => root.render(<App config={config} />));
  const board = () => Array.from(document.querySelectorAll("tbody .team-num")).map((a) => a.textContent);
  const type = (placeholder: string, text: string) =>
    act(async () => {
      const box = input(`[placeholder="${placeholder}"]`);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, text);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await go("teams");
  const sort = document.querySelector<HTMLSelectElement>(".board-sort select")!;
  await act(async () => {
    sort.value = "epa";
    sort.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(board()).toEqual(["2", "1", "7"]);
  await act(async () => document.querySelector<HTMLButtonElement>(".board-sort button")!.click());
  // Lowest first now, with the team that has none still last.
  expect(board()).toEqual(["1", "2", "7"]);
  // Composite is sorted by its rank underneath, but the button describes the scores shown.
  await act(async () => {
    sort.value = "rank";
    sort.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const flip = () => document.querySelector<HTMLButtonElement>(".board-sort button")!;
  const composite = () => Array.from(document.querySelectorAll("tbody .board-composite"), (e) => Number(e.textContent));
  expect(flip().getAttribute("aria-label")).toContain("Highest first");
  expect(document.querySelector("th[aria-sort]")?.getAttribute("aria-sort")).toBe("descending");
  expect(composite()).toEqual([...composite()].sort((a, b) => b - a));
  await act(async () => flip().click());
  expect(flip().getAttribute("aria-label")).toContain("Lowest first");
  expect(composite()).toEqual([...composite()].sort((a, b) => a - b));
  await type("Filter by team number or name", "jugger");
  expect(board()).toEqual(["1"]);
  expect(document.querySelector("tbody .team-name")?.textContent).toBe("The Juggernauts");
  await go("teams/1");
  expect(document.querySelector(".team-card h1")?.textContent).toBe("Team 1");
  expect(document.querySelector(".team-card")?.textContent).toContain("The Juggernauts");
  await go("pit");
  await type("Find a team", "tigers");
  expect(Array.from(document.querySelectorAll(".pit-page .team-num"), (e) => e.textContent)).toEqual(["2"]);
});
it("shows a match's whole lineup, and who nobody scouted", async () => {
  const report = (match: string, team: string) => ({ ...docs[2]!, _id: `m-${match}-${team}`, matchNumber: match, robotNumber: team });
  const all = [...docs, report("1", "1"), report("1", "5"), report("1", "77")];
  const answer = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) =>
    String(url).includes("_changes") && !String(url).includes("feed=longpoll")
      ? Response.json({ last_seq: 5, results: all.map((doc, i) => ({ id: doc._id, seq: i, doc })) })
      : answer(url, init),
  );
  await act(async () => root.unmount());
  root = createRoot(document.getElementById("app")!);
  await act(async () => root.render(<App config={config} />));
  await go("matches");
  const entry = (match = "1") => document.querySelector(`.match-entry[href="#/matches/${match}"]`);
  expect(entry()!.textContent).toContain("2 of 6 scouted");
  expect(entry()!.textContent).toContain("Also reported: 77");
  expect(Array.from(entry()!.querySelectorAll(".lineup-missing"), (e) => e.firstChild?.textContent)).toEqual(["2", "3", "4", "9068"]);
  // Q2 is still to come. Q10 isn't on the schedule, so it lists only what was scouted.
  const under = (heading: string) => Array.from(document.querySelectorAll(`[aria-labelledby="${heading}"] .match-entry`), (e) => e.getAttribute("href"));
  expect(under("matches-coming")).toEqual(["#/matches/2"]);
  expect(under("matches-played")).toEqual(["#/matches/10", "#/matches/1"]);
  // Finds a match by a robot nobody scouted in it.
  const filter = input('[placeholder="Filter by match or team number"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(filter, "9068");
    filter.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(entry()).not.toBeNull();
  expect(entry("10")).toBeNull();
  await go("matches/1");
  const robots = () => Array.from(document.querySelectorAll(".face-off thead .robot-num"), (e) => e.textContent);
  expect(robots()).toEqual(["Red 1", "Red 2", "Red 3", "Blue 4", "Blue 5", "Blue 9068"]);
  expect(input('[href="#/scout?match=1&team=4"]').getAttribute("aria-label")).toContain("Not scouted");
  expect(document.querySelector('[href="#/scout?match=1&team=5"]')).toBeNull();
  expect(document.body.textContent).toContain("Reports also name 77");
  // Before anyone has scouted it, the page still says who's in it.
  await go("matches/2");
  expect(robots()).toHaveLength(6);
  expect(document.body.textContent).not.toContain("No reports for this match");
});
it("ranks Overview's top teams the way the Teams page does", async () => {
  // The chart measures itself, which jsdom can't do.
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const report = (team: string, rating: string) => ({ ...docs[2]!, _id: "m-1-" + team, robotNumber: team, matchNumber: "1", autoPerformance: rating, pointScoring: rating });
  // Scouts like team 1 best, EPA puts it near the end. EPA costs your own team a place too.
  const all = [...docs, report("1", "5"), report("2", "4"), report("3", "1"), { ...report("9068", "3"), pointScoring: "4" }];
  const epa = { "1": 5, "2": 60, "3": 30, "7": 40, "9068": 1 };
  const answer = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) =>
    String(url).includes("team_events")
      ? Response.json(Object.entries(epa).map(([team, total]) => ({ team: +team, epa: { total_points: total } })))
      : String(url).includes("_changes") && !String(url).includes("feed=longpoll")
        ? Response.json({ last_seq: 5, results: all.map((doc, i) => ({ id: doc._id, seq: i, doc })) })
        : answer(url, init),
  );
  await act(async () => root.unmount());
  root = createRoot(document.getElementById("app")!);
  await act(async () => root.render(<App config={config} />));
  const board = () => Array.from(document.querySelectorAll("tbody .team-num")).map((a) => a.textContent);
  const top = () => Array.from(document.querySelectorAll(".leaders .team-num")).map((a) => a.textContent);
  // Your team's place next to its bumper, and in its own numbers below.
  const places = () => [
    document.querySelector(".bumper.own")!.closest(".sheet-robot")!.textContent!.replaceAll("\u00a0", " "),
    document.querySelector(".standing")!.textContent!,
  ];
  await go("teams");
  const overall = board();
  expect(overall[0]).toBe("2");
  await go("overview");
  expect(top()).toEqual(overall);
  expect(overall.indexOf("9068")).toBe(3);
  expect(places()[0]).toContain("4th overall");
  expect(places()[1]).toMatch(/Overall\d+4th of 5/);
  await go("teams");
  await click("Scouting only");
  expect(board()[0]).toBe("1");
  await go("overview");
  expect(top()).toEqual(["1", "2", "9068", "7", "3"]);
  expect(places()[0]).toContain("3rd by scouting");
  expect(places()[1]).toMatch(/Composite[\d.]+3rd of 5/);
  for (const text of places()) expect(text.toLowerCase()).not.toContain("overall");
});
it("compare leaves problems and defense blank for a robot no one has scouted", async () => {
  // Team 2 has been seen by the AI only.
  const ai = { _id: "ai-2026test-2", type: "ai", team: "2", event: "2026test", summary: { counted: 3, cyclesTeleop: 4 }, matches: [] };
  const answer = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) =>
    String(url).includes("_changes") && !String(url).includes("feed=longpoll")
      ? Response.json({ last_seq: 5, results: [...docs, ai].map((doc, i) => ({ id: doc._id, seq: i, doc })) })
      : answer(url, init),
  );
  await act(async () => root.unmount());
  root = createRoot(document.getElementById("app")!);
  await act(async () => root.render(<App config={config} />));
  await go("strategy/compare");
  for (const team of ["7", "2"])
    await act(async () => {
      const add = document.querySelector<HTMLSelectElement>('[aria-label="Add a team"]')!;
      add.value = team;
      add.dispatchEvent(new Event("change", { bubbles: true }));
    });
  const row = (label: string) =>
    Array.from(Array.from(document.querySelectorAll(".compare-table tbody tr")).find((r) => r.querySelector("th")?.textContent === label)!.querySelectorAll("td")).map((d) => d.textContent);
  expect(row("Matches seen")).toEqual(["1", "3"]);
  expect(row("Matches with problems")).toEqual(["0", "—"]);
  expect(row("Plays defense")).toEqual(["Not seen", "—"]);
});
it("opens every page from the phone's tab bar or its More sheet", async () => {
  HTMLDialogElement.prototype.showModal ??= function () {};
  HTMLDialogElement.prototype.close ??= function () {};
  await go("strategy");
  const links = (of: string) => Array.from(document.querySelectorAll(`${of} a[href^="#/"]`)).map((a) => a.getAttribute("href"));
  await act(async () => input(".bottom-nav button").click());
  expect([...links(".bottom-nav"), ...links(".more-sheet")].sort()).toEqual([...new Set([...links(".sidebar .nav"), "#/settings"])].sort());
  expect(input(".bottom-nav button").className).toBe("");
  await act(async () => input('.more-sheet a[href="#/events"]').click());
  expect(document.querySelector(".more-sheet")).toBeNull();
  await go("events");
  // The page is under More, so that's the tab that lights up.
  expect(input(".bottom-nav button").className).toBe("active");
  await act(async () => input(".bottom-nav button").click());
  await act(async () => Array.from(document.querySelectorAll<HTMLButtonElement>(".more-sheet button")).find((b) => b.textContent === "Present")!.click());
  expect(document.querySelector(".more-sheet")).toBeNull();
  await click("Exit presentation");
  expect(document.body.classList.contains("projector")).toBe(false);
});
it("finds Settings pages by name in search", async () => {
  // jsdom has no modal dialogs or scrolling.
  HTMLDialogElement.prototype.showModal ??= function () {};
  HTMLDialogElement.prototype.close ??= function () {};
  Element.prototype.scrollIntoView ??= function () {};
  await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true })));
  const search = input(".palette input");
  expect(document.querySelector('.palette a[href="#/settings/usb"]')).toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "usb");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(document.querySelector('.palette a[href="#/settings/usb"]')?.textContent).toContain("Tablets over USB");
});
it("keeps insights on a separate Settings route and preserves the active event", async () => {
  await go("settings");
  expect(document.querySelector('[role="switch"][aria-label="AI insights"]')).toBeNull();
  const link = document.querySelector('main a[href="#/settings/ai-insights"]')!;
  expect(link.textContent).toBe("AI insights");
  await go(link.getAttribute("href")!.slice(2));
  expect(document.querySelector("main h1")?.textContent).toBe("AI insights");
  expect(document.querySelector('main nav [aria-current="page"]')?.textContent).toBe("AI insights");
  expect(document.body.textContent).not.toContain("Stands database");
  const toggle = input('[role="switch"][aria-label="AI insights"]');
  expect(toggle.checked).toBe(true);
  await act(async () => toggle.click());
  expect(writes[0]).toMatchObject({ _id: "team-settings", activeEvent: "2026test", aiInsights: false });
  await go("settings");
  expect(document.body.textContent).toContain("Stands database");
});

it("previews another GPU source without saving until explicitly requested", async () => {
  await go("settings/ai-insights");
  await act(async () => input('input[name="insights-source"][value="own"]').click());
  expect(document.querySelector('main a[href$=".exe"]')).toBeTruthy();
  expect(document.body.textContent).toContain(`http://${window.location.hostname}:5984`);
  expect(writes).toHaveLength(0);
  await click("Use for Parallax only");
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ _id: "team-settings", gpuSource: "own", aiInsights: false, activeEvent: "2026test" });
});

it.each([false, true])("sends a self-hosted RunPod Start with per-run insights opt-in: %s", async (optIn) => {
  const confirm = vi.fn(() => true);
  vi.stubGlobal("confirm", confirm);
  await go("gpu");
  const checkbox = input('[aria-label="AI insights on this run"]');
  expect(checkbox.checked).toBe(false);
  if (optIn) await act(async () => checkbox.click());
  await click("Start");
  expect(writes[0]).toMatchObject({
    _id: "runner-server",
    command: { action: "start", event: "2026test", gpu: "default", count: 1, hours: 6 },
  });
  if (optIn) {
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("scouting summaries"));
    expect(writes[0]?.command).toHaveProperty("runpodInsights", true);
  } else {
    expect(writes[0]?.command).not.toHaveProperty("runpodInsights");
  }
  expect(checkbox.checked).toBe(false);
});

it("sorts by AI rank and asks before replacing an existing practice order", async () => {
  await click("Start practice");
  await go("teams");
  await click("AI rank");
  const first = () => document.querySelector("tbody .team-num")?.textContent;
  expect(first()).toBe("4499");
  await go("strategy");
  const confirm = vi.fn(() => false);
  vi.stubGlobal("confirm", confirm);
  await click("Use this order");
  const manual = () => listed()[0];
  expect(confirm).not.toHaveBeenCalled();
  expect(manual()).toBe("2240");
  await press("2240", "ArrowDown");
  await click("Use this order");
  expect(confirm).toHaveBeenCalledOnce();
  expect(manual()).toBe("4499");
  confirm.mockReturnValue(true);
  await click("Use this order");
  expect(manual()).toBe("2240");
  expect(writes).toEqual([]);
});

it("saves a scoped offline copy and restores it without connectivity", async () => {
  await click("Download offline copy");
  const scope = JSON.stringify(["couch", "/couchdb", "test", "", ""]);
  await act(async () => {
    expect((await get<ReportFeed>("snapshot:" + scope))?.picks?.[0]?.note).toBe("Reliable");
  });
  await act(async () => root.unmount());
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw Error("Offline");
    }),
  );
  root = createRoot(document.getElementById("app")!);
  await act(async () => {
    root.render(<App config={config} />);
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
  await go("strategy");
  expect(document.body.textContent).toContain("Offline copy");
  expect(document.querySelector("[data-team='1'] .pick-grip")).toBeNull();
  await act(async () => input('[aria-label="Notes and details for 1"]').click());
  expect(input('[aria-label="Notes 1"]').value).toBe("Reliable");
  expect(input('[aria-label="Notes 1"]').readOnly).toBe(true);
});

describe("marking taken teams without a connection", () => {
  const tile = (team: string) => Array.from(document.querySelectorAll<HTMLButtonElement>(".draft-tile")).find((b) => b.textContent === team)!;
  const mark = (team: string) => act(async () => tile(team).click());
  const taken = (team: string) => tile(team).getAttribute("aria-pressed");
  const settle = () => act(async () => new Promise((r) => setTimeout(r, 30)));
  const kept = () => JSON.parse(localStorage.getItem("resonance.marks") ?? "[]") as { team: string }[];
  let answer: typeof fetch;
  const offline = () => vi.mocked(fetch).mockRejectedValue(new TypeError("Failed to fetch"));
  async function reload() {
    await act(async () => root.unmount());
    root = createRoot(document.getElementById("app")!);
    await act(async () => root.render(<App config={config} />));
    await settle();
  }
  async function reconnect() {
    vi.mocked(fetch).mockImplementation(answer);
    await act(async () => window.dispatchEvent(new Event("online")));
    await settle();
  }
  beforeEach(() => {
    answer = vi.mocked(fetch).getMockImplementation()!;
  });

  it("keeps marks through a reload and sends them once it's back", async () => {
    await go("strategy/selection");
    offline();
    // The feed hasn't noticed yet, as when Wi-Fi has just dropped.
    await mark("1");
    await settle();
    expect(taken("1")).toBe("true");
    expect(document.body.textContent).toContain("1 mark waiting to sync");
    await reload();
    await go("strategy/selection");
    expect(taken("1")).toBe("true");
    expect(document.body.textContent).toContain("No connection. Marks are kept on this device");
    await mark("3");
    await settle();
    expect(document.body.textContent).toContain("2 marks waiting to sync");
    expect(writes).toEqual([]);
    // The rest of the list stays read-only.
    await go("strategy");
    expect(document.querySelector(".pick-grip")).toBeNull();
    await go("strategy/selection");
    await reconnect();
    // The mark is one field: what the team wrote about the robot stays.
    expect(writes).toEqual([
      expect.objectContaining({ _id: "pick-2026test-1", selected: true, favorite: true, note: "Reliable" }),
      expect.objectContaining({ _id: "pick-2026test-3", type: "pick", event: "2026test", team: "3", selected: true }),
    ]);
    expect(kept()).toEqual([]);
    expect(taken("1")).toBe("true");
  });

  it("remembers teams that were already taken, but nothing else about them, after a reload", async () => {
    vi.mocked(fetch).mockImplementation(async (url, init) =>
      String(url).includes("_changes") && !String(url).includes("feed=longpoll")
        ? Response.json({ last_seq: 5, results: docs.map((d, i) => ({ id: d._id, seq: i, doc: d.type === "pick" ? { ...d, selected: true } : d })) })
        : answer(url, init),
    );
    await reload();
    offline();
    await reload();
    await go("strategy/selection");
    expect(taken("1")).toBe("true");
    expect(taken("2")).toBe("false");
    const scope = JSON.stringify(["couch", "/couchdb", "test", "", ""]);
    expect(await get("plan:" + scope)).toMatchObject({ taken: ["1"] });
    expect(JSON.stringify(await get("plan:" + scope))).not.toContain("Reliable");
  });

  it("sends the last of several marks, and marks made while one is on its way", async () => {
    await go("strategy/selection");
    let land = () => {};
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (init?.method === "PUT") await new Promise<void>((r) => (land = r));
      return answer(url, init);
    });
    await mark("2");
    await mark("2");
    expect(taken("2")).toBe("false");
    await act(async () => land());
    await settle();
    await act(async () => land());
    await settle();
    expect(writes.map((w) => w.selected)).toEqual([true, false]);
    expect(kept()).toEqual([]);
  });

  it("sends nothing for a mark undone before it could go out", async () => {
    await go("strategy/selection");
    offline();
    await mark("2");
    await settle();
    expect(kept()).toMatchObject([{ team: "2", tried: false }]);
    await mark("2");
    await settle();
    expect(kept()).toEqual([]);
    // Undone while the team's document is being read, just before the write.
    let read = () => {};
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).includes("pick-") && init?.method !== "PUT") await new Promise<void>((r) => (read = r));
      return answer(url, init);
    });
    await mark("3");
    await settle();
    await mark("3");
    await act(async () => read());
    await settle();
    await reconnect();
    expect(writes).toEqual([]);
    expect(taken("3")).toBe("false");
  });

  it("says on the pick list when putting a team back isn't saved", async () => {
    await go("strategy/selection");
    await mark("1");
    await settle();
    await go("strategy");
    vi.mocked(fetch).mockImplementation(async (url, init) => (init?.method === "PUT" ? Response.json({ reason: "Not allowed" }, { status: 403 }) : answer(url, init)));
    await act(async () => input('[aria-label="Put 1 back"]').click());
    await settle();
    expect(document.body.textContent).toContain("1 mark waiting to sync");
  });

  it("still sends marks when the browser's storage is blocked", async () => {
    await go("strategy/selection");
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Full", "QuotaExceededError");
    });
    offline();
    await mark("1");
    await settle();
    expect(document.body.textContent).toContain("keep this page open");
    await reconnect();
    set.mockRestore();
    expect(writes).toEqual([expect.objectContaining({ _id: "pick-2026test-1", selected: true })]);
    expect(document.body.textContent).not.toContain("keep this page open");
  });
});

it("stores the old report and revision when an admin corrects it", async () => {
  await go("events/reports");
  const summary = Array.from(document.querySelectorAll("summary")).find((s) => s.textContent?.includes("Q10"));
  await act(async () => {
    summary!.click();
    await new Promise((r) => setTimeout(r, 5));
  });
  input("[name=robotNumber]").value = "9068";
  await click("Save correction");
  expect(writes[0]).toMatchObject({
    _rev: "1-a",
    robotNumber: "9068",
    event: "2026test",
    history: [{ before: expect.stringContaining('"robotNumber":"7"') }],
  });
});
it("removes a report without deleting it, and restores one", async () => {
  await go("events/reports");
  const summary = Array.from(document.querySelectorAll("summary")).find((s) => s.textContent?.includes("Q10"));
  await act(async () => {
    summary!.click();
    await new Promise((r) => setTimeout(r, 5));
  });
  await click("Remove report");
  expect(writes[0]).toMatchObject({ _id: "m-10-7-1000-ab", _rev: "1-a", type: "removed-match", removed: { at: expect.any(Number) }, robotNumber: "7", autoPerformance: "2" });
  // The one already removed isn't in the history above, only in the list to restore from.
  expect(Array.from(document.querySelectorAll("summary")).some((s) => s.textContent?.includes("Q11"))).toBe(false);
  expect(document.body.textContent).toContain("Q11 · 5 · JokeRemoved by Kim");
  await click("Restore");
  expect(writes[1]).toMatchObject({ _id: "m-11-5-900-cd", _rev: "2-b", type: "match", scouterName: "Joke" });
  expect(writes[1]).not.toHaveProperty("removed");
});
it("writes shifts without overwriting the schedule, and reports missing coverage", async () => {
  await go("events/shifts");
  // Ana is on a shift and has scouted, but is suggested once.
  expect(input("[name=B1]").getAttribute("list")).toBe("scout-names");
  expect(Array.from(document.querySelectorAll("#scout-names option"), (o) => o.getAttribute("value"))).toEqual(["Ana"]);
  input("[name=from]").value = "3";
  input("[name=to]").value = "12";
  input("[name=B1]").value = "Kai";
  await click("Add shift");
  expect(writes[0]).toMatchObject({
    schedule: docs[1]!.schedule,
    shifts: [expect.anything(), { from: 3, to: 12, names: ["", "", "", "Kai", "", ""] }],
  });
  await go("events");
  expect(document.body.textContent).toContain("Nothing's been played yet.");
  // Both matches are still to come, with who's on them.
  expect(document.querySelectorAll(".coverage tbody tr")).toHaveLength(2);
  expect(document.querySelector(".coverage td")?.textContent).toBe("1Ana");
  await act(async () => {
    const select = document.querySelector("select")!;
    select.value = "0";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(document.querySelectorAll(".coverage tbody tr")).toHaveLength(1);
  expect(document.body.textContent).toContain("6 robots missed in 1 played match.");
  expect(document.querySelector(".coverage td.missing")?.textContent).toBe("1Missing, Ana");
  await click("All matches (2)");
  expect(document.querySelectorAll(".coverage tbody tr")).toHaveLength(2);
});
it("history browsing never changes the active event or enables new reports", async () => {
  await act(async () => input('[data-event="2025old"]').click());
  expect(document.querySelector(".event-title h2")?.textContent).toBe("2025old");
  expect(document.querySelector(".event-actions")?.textContent).toBe("Make this the active eventArchive");
  await go("scout");
  expect(input("button[type=submit]").disabled).toBe(true);
  expect(writes).toEqual([]);
});

it("asks for an event first, and hides the key box once one is saved", async () => {
  await go("events/add");
  const box = () => input('.add-event input[type="password"]');
  expect(document.querySelector(".add-event h2")?.textContent).toBe("Add an event");
  // Nothing saved yet, so the key comes first.
  expect(box().closest("details")).toBeNull();
  await act(async () => saveTbaKey("saved"));
  expect(box().closest("details")).not.toBeNull();
  await act(async () => saveTbaKey(""));
  // An address nobody knows opens the event.
  await go("events/coordinator");
  expect(document.querySelector(".event-title h2")?.textContent).toBe("2026test");
});
it("uses the imported pit roster and preserves team preference order", async () => {
  await go("pit");
  expect(document.body.textContent).toContain("imported event roster");
  await go("strategy");
  await press("1", "ArrowDown");
  // Only as far as the team that moved: the rest keep following the ranking.
  expect(writes.at(-1)).toMatchObject({ _id: "event-2026test", order: ["7", "2", "1"] });
});

it("sorts teams into groups that everyone shares, and shows changes before the database answers", async () => {
  await go("strategy");
  expect(listed("first")).toEqual([]);
  let answer = () => {};
  const real = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (init?.method === "PUT") await new Promise<void>((r) => (answer = r));
    return real(url, init);
  });
  await act(async () => input('[aria-label="First pick: 1"]').click());
  expect(writes).toEqual([]);
  expect(listed("first")).toEqual(["1"]);
  await act(async () => answer());
  expect(writes[0]).toMatchObject({ _id: "pick-2026test-1", preference: "First", avoid: false, favorite: true, note: "Reliable" });
  // Avoided teams lose their star, so they don't raise alerts, and old dashboards still read the entry.
  await act(async () => input(`[aria-label="Don't pick: 1"]`).click());
  await act(async () => answer());
  expect(writes[1]).toMatchObject({ preference: "Any", avoid: true, favorite: false });
  expect(listed("avoid")).toEqual(["1"]);
});

it("drags teams by the handle, past open details and through live updates", async () => {
  await go("strategy");
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => frames.push(f));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  let under: Element | null = null;
  document.elementFromPoint = () => under;
  HTMLElement.prototype.setPointerCapture = vi.fn();
  const pointer = (on: EventTarget, type: string, pointerId = 1) =>
    act(async () => {
      on.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, button: 0, clientX: 5, clientY: 300 }), { pointerId }));
    });
  const row = (team: string) => document.querySelector(`[data-team="${team}"]`)!;
  const grab = (team: string) => pointer(row(team).querySelector(".pick-grip")!, "pointerdown");
  const over = (el: Element) => {
    under = el;
    return act(async () => frames.splice(0).forEach((f) => f(0)));
  };
  const dragging = () => document.querySelector(".pick-row.dragging");
  const before = listed();
  const [first, second, third] = before as string[];

  await act(async () => input(`[aria-label="Notes and details for ${third}"]`).click());
  const panel = document.querySelector(".pick-details-row")!;
  await grab(third!);
  await over(panel);
  await pointer(window, "pointerup");
  expect(dragging()).toBeNull();
  expect(listed()).toEqual(before);
  expect(writes).toEqual([]);

  // Another team dropped on the panel lands below its row.
  await grab(first!);
  const held = () => document.querySelector<HTMLElement>(".pick-held");
  expect(held()?.textContent).toContain(first);
  expect(held()!.style.transform).toBe("translate(5px, 300px)");
  await over(panel);
  await pointer(window, "pointerup", 2); // another finger
  expect(dragging()).not.toBeNull();
  await pointer(window, "pointerup");
  expect(held()).toBeNull();
  expect(listed().slice(0, 3)).toEqual([second, third, first]);

  // Regrouping remounts the row, so its old handle never hears the pointer again.
  await grab(first!);
  const old = row(first!);
  await act(async () => input(`[aria-label="First pick: ${first}"]`).click());
  expect(old.isConnected).toBe(false);
  expect(dragging()).not.toBeNull();
  await pointer(window, "pointercancel");
  expect(dragging()).toBeNull();
});

it("puts a team back when saving its group fails", async () => {
  await go("strategy");
  const real = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => (init?.method === "PUT" ? Response.json({ reason: "No room" }, { status: 507 }) : real(url, init)));
  await act(async () => input('[aria-label="First pick: 2"]').click());
  expect(listed("first")).toEqual([]);
  expect(document.querySelector("[role=alert]")?.textContent).toContain("No room");
});

it("marks teams taken during alliance selection, by number or by tile, with undo", async () => {
  await click("Start practice");
  await go("strategy/selection");
  const left = () => document.querySelector(".draft-count b")?.textContent;
  const status = () => document.querySelector(".draft-status")?.textContent;
  const enter = async (team: string) => {
    await act(async () => {
      const field = input(".draft-entry input");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, team);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Mark taken");
  };
  expect(left()).toBe("11");
  await enter("02240");
  expect(status()).toContain("2240 marked taken");
  expect(document.querySelector('[aria-label="Mark 2240 taken"]')).toBeNull();
  await enter("2240");
  expect(status()).toContain("already marked taken");
  await enter("9068");
  expect(status()).toContain("your own team");
  await enter("9999");
  expect(status()).toContain("isn't at this event");
  const tile = Array.from(document.querySelectorAll<HTMLButtonElement>(".draft-tile")).find((b) => b.textContent === "1619")!;
  await act(async () => tile.click());
  expect(left()).toBe("9");
  await click("Undo");
  await click("Undo");
  expect(left()).toBe("11");
  expect(status()).not.toContain("Undo");
});

it("keeps scouting during a slow upload and preserves another tab's queued report", async () => {
  await go("scout");
  let finish!: (response: Response) => void;
  vi.mocked(fetch).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await act(async () => {
    input("#scout-auto").click();
    input("#scout-teleop").click();
  });
  await click("Save report");
  expect(input("#scout-matchNumber").value).toBe("2");
  expect(document.body.textContent).toContain("Saved in this browser");
  const queue = JSON.parse(localStorage.getItem("resonance.outbox")!);
  expect(queue).toHaveLength(1);
  const other = { ...queue[0], target: "other-db" };
  localStorage.setItem("resonance.outbox", JSON.stringify([...queue, other]));
  await act(async () => input("#scout-auto").click());
  await act(async () => finish(Response.json({ ok: true, id: queue[0].doc._id, rev: "1-a" })));
  expect(input("#scout-auto").checked).toBe(true);
  expect(document.body.textContent).not.toContain("Saved in this browser");
  expect(JSON.parse(localStorage.getItem("resonance.outbox")!)).toEqual([other]);
});

it("keeps a draft and the original queue when browser storage is damaged", async () => {
  await go("scout");
  localStorage.setItem("resonance.outbox", "{");
  await act(async () => {
    input("#scout-auto").click();
    input("#scout-teleop").click();
  });
  await click("Save report");
  expect(document.body.textContent).toContain("Cannot read the upload queue");
  expect(input("#scout-auto").checked).toBe(true);
  expect(localStorage.getItem("resonance.outbox")).toBe("{");
  expect(writes).toHaveLength(0);
});

it("reviews a report file before importing it and keeps its original ID", async () => {
  await go("events/reports");
  const report = { ...docs[2], _id: "m-10-7-1000-new", source: "android", scoutingTeam: "9068", text: "Fast", special: "None" };
  const picker = input('input[accept*="json"]');
  Object.defineProperty(picker, "files", { value: [{ size: 512, text: async () => JSON.stringify(report) }] });
  await act(async () => {
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(writes).toHaveLength(0);
  await click("Import Ana · Q10 · 7");
  expect(writes[0]).toMatchObject({ _id: report._id, text: "Fast" });
  expect(writes[0]).not.toHaveProperty("_rev");
});

it("drains a second save made during an upload and retries after reconnecting", async () => {
  await go("scout");
  let finish!: (response: Response) => void;
  vi.mocked(fetch)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockRejectedValueOnce(new TypeError("Offline"));
  for (let i = 0; i < 2; i++) {
    await act(async () => {
      input("#scout-auto").click();
      input("#scout-teleop").click();
    });
    await click("Save report");
  }
  const queued = JSON.parse(localStorage.getItem("resonance.outbox")!);
  expect(queued).toHaveLength(2);
  await act(async () => finish(Response.json({ ok: true, id: queued[0].doc._id, rev: "1-a" })));
  expect(JSON.parse(localStorage.getItem("resonance.outbox")!)).toHaveLength(1);
  expect(document.body.textContent).toContain("Retry now");
  await act(async () => {
    window.dispatchEvent(new Event("online"));
  });
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ matchNumber: "2", robotNumber: "9068" });
  expect(localStorage.getItem("resonance.outbox")).toBe("[]");
  expect(document.body.textContent).not.toContain("Retry now");
});

it("prevents pit submission while a photo is decoding and recovers after a bad image", async () => {
  await go("pit/9068");
  let reject!: (reason: Error) => void;
  vi.stubGlobal("createImageBitmap", () => new Promise((_, fail) => { reject = fail; }));
  const picker = input('input[type="file"]');
  Object.defineProperty(picker, "files", { value: [new File(["invalid"], "robot.jpg")] });
  await act(async () => { picker.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(input("button[type=submit]").disabled).toBe(true);
  expect(document.body.textContent).toContain("Processing photo");
  await act(async () => reject(new Error("Invalid image")));
  expect(input("button[type=submit]").disabled).toBe(false);
  expect(document.body.textContent).toContain("Could not load this image");
  expect(writes).toHaveLength(0);
});


it("includes queued robot coverage when opening a fresh scouting form", async () => {
  await go("scout?match=1&team=1");
  vi.mocked(fetch).mockRejectedValue(new TypeError("Offline"));
  await act(async () => {
    input("#scout-auto").click();
    input("#scout-teleop").click();
  });
  await click("Save report");
  await go("scout");
  expect(input("#scout-matchNumber").value).toBe("2");
  expect(input("#scout-robotNumber").value).toBe("9068");
  await go("scout?team=2");
  expect(input("#scout-matchNumber").value).toBe("1");
  expect(input("#scout-robotNumber").value).toBe("2");
  const field = input("#scout-matchNumber");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "2");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(field.value).toBe("2");
  expect(input("#scout-robotNumber").value).toBe("2");
  expect(document.body.textContent).toContain("Manual override");
});

it("picks a robot from the match, and keeps its seat for every match", async () => {
  localStorage.setItem("resonance.scoutName", "Bo");
  await go("scout");
  const picked = () => document.querySelector('.robots [aria-pressed="true"]')?.getAttribute("data-team");
  const seat = () => document.querySelector<HTMLInputElement>(".seat-pin input");
  expect(input("#scout-matchNumber").value).toBe("1");
  expect(picked()).toBeUndefined();
  expect(seat()).toBeNull();
  await act(async () => input('.robots [data-team="4"]').click());
  expect(input("#scout-robotNumber").value).toBe("4");
  expect(document.querySelector(".seat-pin")?.textContent).toBe("Always scout Blue 1");
  await act(async () => seat()!.click());
  expect(localStorage.getItem("resonance.seat")).toBe("B1");
  // The arrows follow the schedule, and stop at either end of it.
  expect(input('[aria-label="Previous match"]').disabled).toBe(true);
  await act(async () => input('[aria-label="Next match"]').click());
  expect(input("#scout-matchNumber").value).toBe("2");
  expect(picked()).toBe("3");
  expect(input('[aria-label="Next match"]').disabled).toBe(true);
  // A name on this browser is one line until someone changes it.
  expect(document.querySelector("#scout-scouterName")).toBeNull();
  await click("Change");
  await click("Ana");
  expect(document.querySelector(".scout-as")?.textContent).toContain("Scouting as Ana");
  expect(picked()).toBe("9068");
});

it("switches to the next scout's robot while their name is typed, but never drops a picked one", async () => {
  const shifts = [{ from: 1, to: 2, names: ["Ana", "Bo", "", "", "", ""] }];
  const answer = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) =>
    String(url).includes("_changes") && !String(url).includes("feed=longpoll")
      ? Response.json({ last_seq: 5, results: docs.map((doc, i) => ({ id: doc._id, seq: i, doc: doc._id === "event-2026test" ? { ...doc, shifts } : doc })) })
      : answer(url, init),
  );
  await act(async () => root.unmount());
  root = createRoot(document.getElementById("app")!);
  await act(async () => root.render(<App config={config} />));
  const type = async (name: string) => {
    for (let n = 0; n <= name.length; n++)
      await act(async () => {
        const field = input("#scout-scouterName");
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, name.slice(0, n));
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
  };
  await go("scout");
  expect(input("#scout-robotNumber").value).toBe("1");
  await click("Change");
  await type("Bo");
  expect(input("#scout-robotNumber").value).toBe("2");
  expect(document.body.textContent).not.toContain("Manual override");
  await act(async () => input('.robots [data-team="4"]').click());
  await type("Ana");
  expect(input("#scout-robotNumber").value).toBe("4");
  // Leaving the field half-typed to tap a name keeps the names there to tap.
  await type("B");
  await act(async () => {
    input("#scout-scouterName").focus();
    input("#scout-scouterName").blur();
  });
  await click("Bo");
  expect(document.querySelector(".scout-as")?.textContent).toContain("Scouting as Bo");
});

it("undoes a clear, persists the restored match draft and expires undo on edit", async () => {
  await go("scout");
  await act(async () => input('.robots [data-team="9068"]').click());
  await act(async () => input("#scout-auto").click());
  await click("Clear");
  expect(input("#scout-auto").checked).toBe(false);
  await click("Undo");
  await go("events");
  await go("scout");
  expect(input("#scout-auto").checked).toBe(true);
  expect(input("#scout-robotNumber").value).toBe("9068");
  await click("Clear");
  await act(async () => input("#scout-teleop").click());
  expect(document.querySelector(".scout-actions")?.textContent).not.toContain("Undo");
  expect(writes).toHaveLength(0);
});

it("can undo loading a previous pit visit and clearing the draft", async () => {
  await go("pit/9068");
  await act(async () => input("#pit-drivetrain").click());
  vi.mocked(fetch).mockRejectedValue(new TypeError("Offline"));
  await click("Save pit report");
  await click("Start from it");
  expect(input("#pit-drivetrain").checked).toBe(true);
  await click("Undo");
  expect(input("#pit-drivetrain").checked).toBe(false);
  await act(async () => input("#pit-drivetrain").click());
  await click("Clear");
  await click("Undo");
  expect(input("#pit-drivetrain").checked).toBe(true);
});

it("asks again at once when the device comes back online, without reporting a problem", async () => {
  const polls = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes("feed=longpoll"));
  const real = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((url, init) =>
    String(url).includes("feed=longpoll")
      ? new Promise((_, reject) => init!.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))))
      : real(url, init),
  );
  // Start over, so the hanging request is one the feed can drop.
  await act(async () => root.unmount());
  root = createRoot(document.getElementById("app")!);
  await act(async () => root.render(<App config={config} />));
  const hanging = polls().length;
  await act(async () => {
    window.dispatchEvent(new Event("online"));
  });
  expect(polls()).toHaveLength(hanging + 1);
  expect(polls()[hanging - 1]![1]!.signal!.aborted).toBe(true);
  expect(document.body.textContent).toContain("Live");
  expect(document.body.textContent).not.toContain("Reconnecting");
});
