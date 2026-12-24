// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { demoAi, demoAiMatches, demoReports } from "../lib/demo";
import { joinProblems } from "../lib/scout";
import type { ReportFeed } from "../lib/useReports";
import { Matches } from "./Matches";

const NOW = Date.now();
const aiMatches = demoAiMatches(NOW);
const feed = {
  status: "demo", event: null, loaded: true, reports: demoReports(NOW), pits: [], ai: demoAi(NOW), aiMatches, aiInsights: [], gpus: [], settings: null,
} as unknown as ReportFeed;

let el: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  el = document.createElement("div");
  root = createRoot(el);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
const show = (match?: string, over: Partial<ReportFeed> = {}) =>
  act(async () => root.render(<Matches feed={{ ...feed, ...over }} match={match} fresh={new Set()} now={NOW} team="9068" />));
const chip = (label: string) => Array.from(el.querySelectorAll("button")).find((b) => b.textContent === label);

it("forgets which robot was picked out when stepping to another match", async () => {
  const picked = () => el.querySelectorAll('.path-key[aria-pressed="true"]').length;
  await show(aiMatches[0]!.match);
  await act(async () => el.querySelector<HTMLButtonElement>('.path-key[aria-pressed="false"]')!.click());
  const before = picked();
  expect(before).toBeGreaterThan(0);
  await show(aiMatches[1]!.match);
  expect(el.querySelectorAll(".path-key").length).toBeGreaterThan(0);
  expect(picked()).toBeLessThan(before);
});

it("shows a report for a robot Parallax missed when nobody has the lineup", async () => {
  const seen = { ...aiMatches[0]!, robots: aiMatches[0]!.robots.slice(0, 4) };
  const report = { ...feed.reports[0]!, id: "r-777", matchNumber: seen.match, robotNumber: "777", special: "Tipped Over", text: "Intake fell off" };
  await show(seen.match, { aiMatches: [seen], reports: [report] });
  expect(el.textContent).toContain("777");
  expect(el.textContent).toContain("Intake fell off");
});

it("keeps a filter's button until it's turned off", async () => {
  await show();
  await act(async () => chip("Robot problems")!.click());
  await show(undefined, { reports: feed.reports.map((r) => ({ ...r, special: joinProblems([]) })) });
  expect(el.textContent).toContain("Clear the filters");
  await act(async () => chip("Robot problems")!.click());
  expect(el.textContent).not.toContain("Clear the filters");
  expect(chip("Robot problems")).toBeUndefined();
});
