// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { demoAi, demoAiMatches, demoPits, demoReports } from "../lib/demo";
import { teamRows } from "../lib/stats";
import type { OutsideNumbers } from "../lib/useOfficial";
import type { ReportFeed } from "../lib/useReports";
import { Team } from "./Team";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const NOW = Date.now();
const reports = demoReports(NOW);
const teams = teamRows(reports);
const feed = {
  status: "live", event: "2026cocc", loaded: true, reports, pits: demoPits(NOW), ai: demoAi(NOW), aiMatches: demoAiMatches(NOW), aiInsights: [], gpus: [], settings: null,
} as unknown as ReportFeed;
const epa = (total: number) => ({ team: "", name: "Banshee", total, auto: 8, teleop: 20, endgame: 5, rank: null, scope: "season" as const });
const outside = (over: Partial<OutsideNumbers> = {}): OutsideNumbers => ({ event: "2026cocc", access: { kind: "direct", key: "k" }, epa: { status: "off" }, standings: { status: "off" }, ...over });

async function open(o: OutsideNumbers) {
  const el = document.createElement("div");
  await act(async () => createRoot(el).render(<Team feed={feed} teams={teams} team="9068" now={NOW} mode="both" outside={o} />));
  const row = (label: string) => Array.from(el.querySelectorAll(".strip-row")).find((r) => r.querySelector(".strip-label")?.firstChild?.textContent === label);
  return { el, row };
}

it("compares a team by Statbotics and The Blue Alliance, and says when Statbotics is down", async () => {
  const standings = {
    status: "ok" as const,
    data: new Map([
      ["9068", { opr: { opr: 31.46, dpr: 10, ccwm: 21.5 }, rank: { rank: 3, wins: 5, losses: 1, ties: 0, of: 40 } }],
      ["4499", { opr: { opr: 40, dpr: 10, ccwm: 1 }, rank: null }],
    ]),
  };
  const down = await open(outside({ epa: { status: "error", message: "Statbotics returned 500." }, standings }));
  expect(down.el.textContent).toContain("Statbotics is unavailable, so there's no EPA.");
  expect(down.row("EPA")).toBeUndefined();
  expect(down.row("OPR")!.querySelector("b")!.textContent).toBe("31.5");
  expect(down.row("OPR")!.textContent).toContain("2nd of 2");
  expect(down.el.textContent).toContain("3rd in the official rankings, 5-1-0");
  expect(down.el.textContent).toContain("CCWM");

  const up = await open(outside({ epa: { status: "ok", data: new Map([["9068", epa(50)], ["4499", epa(40)]]) } }));
  expect(up.el.querySelector(".team-card")!.textContent).toContain("Banshee");
  expect(up.row("EPA")!.textContent).toContain("Points added, this season");
  expect(up.row("EPA")!.textContent).toContain("1st of 2");
  expect(up.row("OPR")).toBeUndefined();
});

it("shows one field at a time", async () => {
  const { el } = await open(outside());
  const shown = () => Array.from(el.querySelectorAll<HTMLElement>(".team-field > div:not(.seg)")).filter((d) => !d.hidden);
  expect(shown()).toHaveLength(1);
  expect(shown()[0]!.textContent).toContain("autos overlaid");
  const drives = Array.from(el.querySelectorAll("button")).find((b) => b.textContent === "Where it drives")!;
  await act(async () => drives.click());
  expect(drives.getAttribute("aria-pressed")).toBe("true");
  expect(shown()).toHaveLength(1);
  expect(shown()[0]!.textContent).toContain("Own zone 62%");
});
