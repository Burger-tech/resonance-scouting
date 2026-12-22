// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { upsertDoc } from "../lib/couch";
import type { Patch } from "../lib/events";
import type { MatchReport } from "../lib/types";
import { canFix, FIX_WINDOW_MS, FixReport } from "./FixReport";

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

const report = {
  id: "m-12-254-1-aaa",
  matchNumber: "12",
  robotNumber: "254",
  scouterName: "Ana",
  scoutingTeam: "9068",
  autoPerformance: "3",
  pointScoring: "4",
  special: "None / Normal Operation",
  text: "fast",
  timestamp: 1_000,
} as MatchReport;

it("allows a fix only for a while after saving", () => {
  expect(canFix(report, 1_000 + FIX_WINDOW_MS - 1)).toBe(true);
  expect(canFix(report, 1_000 + FIX_WINDOW_MS)).toBe(false);
});

it("saves the fix as a correction that keeps the earlier values", async () => {
  const fix = vi.fn(async (_id: string, _patch: Patch) => {});
  const done = vi.fn();
  await act(async () => root.render(<FixReport report={report} by="Ana" fix={fix} onDone={done} />));
  const team = document.querySelector<HTMLInputElement>("input[inputmode=numeric]")!;
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(team, "1678");
    team.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => [...document.querySelectorAll("button")].find((b) => b.textContent === "Save fix")!.click());
  expect(fix).toHaveBeenCalledOnce();
  const [id, patch] = fix.mock.calls[0]!;
  expect(id).toBe(report.id);
  const written = (patch as (c: Record<string, unknown> | null) => Record<string, unknown>)({ history: [{ by: "Kai", at: 1, before: "{}" }] });
  expect(written).toMatchObject({ robotNumber: "1678", autoPerformance: "3", pointScoring: "4", text: "fast" });
  const history = written.history as { by: string; before: string }[];
  expect(history).toHaveLength(2);
  expect(history[1]).toMatchObject({ by: "Ana" });
  expect(JSON.parse(history[1]!.before)).toMatchObject({ robotNumber: "254" });
  expect(done).toHaveBeenCalled();
});

it("won't write over a report someone changed after the form opened, and drops leading zeros", async () => {
  const fix = vi.fn(async (_id: string, _patch: Patch) => {});
  await act(async () => root.render(<FixReport report={{ ...report, rev: "1-a" }} by="Ana" fix={fix} onDone={() => {}} />));
  const team = document.querySelector<HTMLInputElement>("input[inputmode=numeric]")!;
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(team, "01678");
    team.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => [...document.querySelectorAll("button")].find((b) => b.textContent === "Save fix")!.click());
  const patch = fix.mock.calls[0]![1] as (c: Record<string, unknown> | null) => Record<string, unknown>;
  expect(patch(null)).toMatchObject({ _rev: "1-a", robotNumber: "1678" });
  const request = vi.fn(async () => Response.json({ _id: report.id, _rev: "2-b", robotNumber: "118" }));
  vi.stubGlobal("fetch", request);
  await expect(upsertDoc({ url: "/db", db: "test", username: "", password: "" }, report.id, patch)).rejects.toMatchObject({ status: 409, message: expect.stringContaining("changed") });
  expect(request).toHaveBeenCalledTimes(1);
  vi.unstubAllGlobals();
});
