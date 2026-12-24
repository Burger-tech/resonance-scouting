// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { demoAi, demoAiMatches, demoReports } from "../lib/demo";
import type { ReportFeed } from "../lib/useReports";
import { Matches } from "./Matches";

const NOW = Date.now();
const aiMatches = demoAiMatches(NOW);
const feed = {
  status: "demo", event: null, loaded: true, reports: demoReports(NOW), pits: [], ai: demoAi(NOW), aiMatches, aiInsights: [], gpus: [], settings: null,
} as unknown as ReportFeed;

it("forgets which robot was picked out when stepping to another match", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  const root = createRoot(el);
  const show = (match: string) => act(async () => root.render(<Matches feed={feed} match={match} fresh={new Set()} now={NOW} team="9068" />));
  const picked = () => el.querySelectorAll('.path-key[aria-pressed="true"]').length;
  await show(aiMatches[0]!.match);
  await act(async () => el.querySelector<HTMLButtonElement>('.path-key[aria-pressed="false"]')!.click());
  const before = picked();
  expect(before).toBeGreaterThan(0);
  await show(aiMatches[1]!.match);
  expect(el.querySelectorAll(".path-key").length).toBeGreaterThan(0);
  expect(picked()).toBeLessThan(before);
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
