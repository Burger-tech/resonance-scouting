// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { simulation } from "../lib/practice";
import { AuthClient, Session, api } from "../lib/session";
import { toGpuStatus, toTeamSettings } from "../lib/teamdocs";
import { InsightsSetup } from "./InsightsSetup";

let root: Root;
const session = new Session(new AuthClient("https://auth.example"), "test", { onMe() {}, onExpired() {} });
const hosted = { session, team: 9068 };
const save = vi.fn(async () => {});
const feed = { ...simulation(Date.now()), status: "live" as const, settings: null, gpus: [] };
const machine = (at: number, state = "waiting") =>
  toGpuStatus({
    _id: "gpu-team-pc",
    type: "gpu",
    name: "Team PC",
    updatedAt: at,
    runner: { id: "team-pc", mode: "local" },
    insights: { state, message: "Waiting", at, model: null, device: null },
  })!;
const toggle = () => document.querySelector<HTMLInputElement>('[role="switch"]')!;
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === text)!;
const choose = async (i: number) => act(async () => document.querySelectorAll<HTMLInputElement>('input[type="radio"]')[i]!.click());

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  save.mockClear();
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("skipping onboarding doesn't opt in, and the first toggle opens setup instead of enabling", async () => {
  const next = vi.fn();
  await act(async () => root.render(<InsightsSetup hosted={hosted} feed={feed} onSave={save} onNext={next} />));
  await act(async () => button("Skip for now").click());
  expect(next).toHaveBeenCalledOnce();
  await act(async () => root.render(<InsightsSetup key="settings" hosted={hosted} feed={feed} onSave={save} />));
  expect(toggle().checked).toBe(false);
  await act(async () => toggle().click());
  expect(button("Enable AI insights").disabled).toBe(true);
  await choose(0);
  for (const ext of [".exe", ".deb", ".pkg.tar.zst"]) expect(document.querySelector(`a[href$="${ext}"]`)).toBeTruthy();
  await act(async () => button("Cancel").click());
  expect(toggle().checked).toBe(false);
  expect(save).not.toHaveBeenCalled();
});

it("creates a connection key only on demand and waits for the local runner", async () => {
  const create = vi
    .spyOn(api, "createAgent")
    .mockResolvedValue({ agent: { name: "Team PC", id: "id", createdAt: "now", lastUsedAt: null }, key: "rsa_TEST" });
  const render = (age: number, state?: string) =>
    act(async () =>
      root.render(<InsightsSetup hosted={hosted} feed={{ ...feed, gpus: [machine(Date.now() - age, state)] }} onSave={save} />),
    );
  await render(100_000);
  await act(async () => button("Set up AI insights").click());
  await choose(0);
  expect(create).not.toHaveBeenCalled();
  await act(async () => button("Create connection key").click());
  expect(create).toHaveBeenCalledWith(session, 9068, "Team PC");
  expect(document.querySelector('a[href*="rsa_TEST"]')).toBeNull();
  expect(button("Enable AI insights").disabled).toBe(true);
  await render(0, "off");
  expect(button("Enable AI insights").disabled).toBe(true);
  await act(async () =>
    root.render(<InsightsSetup hosted={hosted} feed={{ ...feed, gpus: [{ ...machine(Date.now()), name: "Other PC" }] }} onSave={save} />),
  );
  expect(button("Enable AI insights").disabled).toBe(true);
  await render(0);
  await act(async () => button("Enable AI insights").click());
  expect(save).toHaveBeenCalledWith(true, "own", "gpu-team-pc");
});

it("requires a ready RunPod setup and never starts a rental", async () => {
  const start = vi.spyOn(api, "runnerCommand");
  const render = (ready: boolean) =>
    act(async () =>
      root.render(
        <InsightsSetup
          feed={feed}
          hosted={{
            ...hosted,
            cloud: {
              info: { online: true, gpus: [], maxPods: 1, maxHours: 10 },
              keys: {
                configured: true,
                ready,
                keys: { hf: { set: false }, runpod: { set: false }, tba: { set: false }, jev: { set: false } },
                updatedAt: null,
                updatedBy: null,
              },
              prices: null,
              pricesError: null,
              setKeys() {},
              reloadKeys() {},
            },
          }}
          onSave={save}
        />,
      ),
    );
  await render(false);
  await act(async () => toggle().click());
  await choose(1);
  expect(button("Enable AI insights").disabled).toBe(true);
  await render(true);
  await act(async () => button("Enable AI insights").click());
  expect(save).toHaveBeenCalledWith(true, "cloud", undefined);
  expect(start).not.toHaveBeenCalled();
});

it("allows a completed source to resume; members can't start setup", async () => {
  const settings = toTeamSettings({ _id: "team-settings", gpuSource: "own", aiInsightsSetup: "own", aiInsights: false });
  await act(async () => root.render(<InsightsSetup feed={{ ...feed, settings }} hosted={hosted} onSave={save} />));
  await act(async () => toggle().click());
  expect(save).toHaveBeenCalledWith(true, undefined, undefined);
  await act(async () => root.render(<InsightsSetup feed={feed} hosted={hosted} />));
  expect(toggle().disabled).toBe(true);
  expect(button("Set up AI insights")).toBeUndefined();
});
