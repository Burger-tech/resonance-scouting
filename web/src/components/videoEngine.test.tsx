// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { simulation } from "../lib/practice";
import { toCameraCheck, toGpuStatus } from "../lib/teamdocs";
import { TeamDocs } from "../lib/useReports";
import { Gpu } from "../pages/Gpu";
import { VideoEngineCard } from "./videoEngine";

const NOW = 1_800_000_000_000;
const FIT = "2026cocc_qm1-1800000000";
const send = vi.fn(async () => "id");
const control = { blocked: null, send };
const engine = { choice: "fvs", state: "ready", event: "2026cocc", supported: true, camera: null, cameraReady: true, fvs: 12, parallax: 1, recent: [] };
const pc = (over: object | null | undefined, mode = "local", at = NOW) =>
  toGpuStatus({ _id: "gpu-shop", type: "gpu", name: "Shop PC", updatedAt: at, runner: { id: "shop", mode, state: "running", event: "2026cocc", engine: over && { ...engine, ...over } } })!;
const picture = { _id: "ai-camera-shop", type: "ai-camera", runner: "shop", fit: FIT, image: "data:image/jpeg;base64,anBn" };
const feed = (g: ReturnType<typeof pc>, cameras = [toCameraCheck(picture)!]) => ({ ...simulation(NOW), status: "live" as const, settings: null, gpus: [g], cameras });

let root: Root;
const page = () => document.body.textContent ?? "";
const toggle = () => document.querySelector<HTMLInputElement>('[role="switch"]')!;
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === text)!;
const show = (g: ReturnType<typeof pc>, c: { blocked: string | null; send: typeof send } = control, cameras?: never[]) =>
  act(async () => root.render(<VideoEngineCard feed={feed(g, cameras)} control={c} now={NOW} />));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  send.mockReset().mockResolvedValue("id");
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("turns frc-vision-scout on and waits for the computer to say so", async () => {
  await show(pc({ choice: "parallax", state: "off" }));
  expect(toggle().checked).toBe(false);
  await act(async () => toggle().click());
  expect(send).toHaveBeenCalledWith("shop", { action: "engine", engine: "fvs" });
  expect(toggle().checked).toBe(true);
  expect(page()).toContain("picks it up within a few seconds");
  await show(pc({ state: "installing", message: "Downloading PyTorch" }));
  expect(page()).toContain("Installing. Shop PC is getting it ready. Downloading PyTorch. Parallax does every match until then.");
  await act(async () => toggle().click());
  expect(send).toHaveBeenLastCalledWith("shop", { action: "engine", engine: "parallax" });
});

it("follows a later change by someone else", async () => {
  await show(pc({ choice: "parallax", state: "off" }));
  await act(async () => toggle().click());
  await show(pc({}));
  await show(pc({ choice: "parallax", state: "off" }));
  expect(toggle().checked).toBe(false);
  expect(page()).not.toContain("picks it up within a few seconds");
  await act(async () => toggle().click());
  expect(send).toHaveBeenLastCalledWith("shop", { action: "engine", engine: "fvs" });
});

it("goes back when the change didn't go through", async () => {
  send.mockRejectedValue(new Error("No connection."));
  await show(pc({ choice: "parallax", state: "off" }));
  await act(async () => toggle().click());
  expect(toggle().checked).toBe(false);
  expect(page()).toContain("No connection.");
});

it("can't be changed by a member, on a computer that's off, or by a runner from before it", async () => {
  await show(pc({}), { blocked: "Admins only.", send });
  expect(toggle().disabled).toBe(true);
  await show(pc({}, "local", NOW - 10 * 60_000));
  expect(toggle().disabled).toBe(true);
  await show(pc(null));
  expect(toggle().disabled).toBe(true);
  expect(page()).toContain("Locked until Shop PC is updated. It's online, but still runs the old version.");
  expect(page()).toContain("How to update Shop PC");
  await show(pc(null, "local", NOW - 2 * 60 * 60_000));
  expect(page()).toContain("It's offline, last seen 2 h ago.");
  expect(page()).toContain("Turn on Shop PC and open Resonance Desktop on it.");
  await show(pc({}));
  expect(page()).not.toContain("How to update");
  // Rented GPUs always use Parallax.
  await show(pc({}, "runpod"));
  expect(toggle()).toBeNull();
});

it("asks an admin about the camera, with its picture", async () => {
  const waiting = pc({ camera: { fit: FIT, match: "2026cocc_qm1" }, cameraReady: false });
  await show(waiting, control, []);
  expect(button("They fit").disabled).toBe(true);
  await show(waiting, { blocked: "Admins only.", send });
  expect(button("They fit")).toBeUndefined();
  await show(waiting);
  expect(document.querySelector<HTMLImageElement>(".camera-check img")!.src).toBe(picture.image);
  expect([...document.querySelectorAll(".camera-ends img")].map((i) => i.getAttribute("alt"))).toEqual(["The left end, enlarged", "The right end, enlarged"]);
  await act(async () => button("They don't fit").click());
  expect(send).toHaveBeenCalledWith("shop", { action: "camera", fit: FIT, approve: false });
  expect(page()).toContain("The next match uses your answer");
});

it("shows on the AI page what went to Parallax and why", async () => {
  const g = pc({ recent: [{ match: "2026cocc_qm4", engine: "parallax", reason: "it isn't sure which robot is which" }, { match: "2026cocc_qm5", engine: "fvs" }] });
  await act(async () => root.render(<Gpu feed={feed(g)} hosted control={control} now={NOW} />));
  expect(page()).toContain("Faster video engine: On. It does the matches of 2026cocc.");
  expect(page()).toContain("Matches so far: 12 by the faster engine, 1 by Parallax.");
  expect(page()).toContain("Q4 went to Parallax: the faster engine isn't sure which robot is which.");
});

it("says what happens next before the first camera check", async () => {
  const show = async (over: object) => act(async () => root.render(<Gpu feed={feed(pc({ cameraReady: false, fvs: 0, ...over }))} hosted control={control} now={NOW} />));
  await show({ recent: [{ match: "2026cocc_qm9", engine: "parallax", reason: "it isn't installed yet" }] });
  expect(page()).toContain("Faster video engine: Ready. Nothing to do yet. During the next match of 2026cocc");
  expect(page()).toContain("Q9 went to Parallax: the faster engine was still installing.");
  await show({ camera: { fit: FIT, match: "2026cocc_qm10" }, recent: [{ match: "2026cocc_qm10", engine: "parallax", reason: "someone has to check the camera position first" }] });
  expect(page()).toContain("Waiting for you.");
  expect(page()).toContain("Q10 went to Parallax: the camera hadn't been checked yet.");
  await show({ recent: [{ match: "2026cocc_qm14", engine: "parallax", reason: "its camera position couldn't be worked out for this event" }] });
  expect(page()).toContain("Not for this event.");
});

it("only takes an inline picture, and drops it once it's deleted", () => {
  expect(toCameraCheck({ ...picture, image: "https://example.com/x.jpg" })).toBeNull();
  const docs = new TeamDocs();
  docs.apply([{ id: picture._id, doc: picture } as never]);
  expect(docs.snapshot().cameras).toHaveLength(1);
  docs.apply([{ id: picture._id, deleted: true } as never]);
  expect(docs.snapshot().cameras).toHaveLength(0);
});
