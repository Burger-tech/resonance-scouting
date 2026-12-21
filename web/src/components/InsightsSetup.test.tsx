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
  vi.spyOn(api, "agents").mockResolvedValue({ agents: [] });
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("skipping onboarding requires verification in Settings instead of a direct toggle", async () => {
  const next = vi.fn();
  await act(async () => root.render(<InsightsSetup hosted={hosted} feed={feed} onSave={save} onNext={next} />));
  await act(async () => button("Skip for now").click());
  expect(next).toHaveBeenCalledOnce();
  await act(async () => root.render(<InsightsSetup key="settings" hosted={hosted} feed={feed} onSave={save} />));
  expect(toggle()).toBeNull();
  expect(button("Enable AI insights").disabled).toBe(true);
  await choose(0);
  for (const ext of [".exe", ".deb", ".pkg.tar.zst"]) expect(document.querySelector(`a[href$="${ext}"]`)).toBeTruthy();
  expect(document.querySelector('a[href="#/settings"]')?.textContent).toBe("Back to Settings");
  expect(toggle()).toBeNull();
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
  await choose(1);
  expect(create).not.toHaveBeenCalled();
  expect(document.querySelectorAll("form")).toHaveLength(1);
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
  await choose(2);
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
  expect(save).toHaveBeenCalledWith(true);
  await act(async () => root.render(<InsightsSetup feed={feed} hosted={hosted} />));
  expect(toggle()).toBeNull();
  expect(button("Enable AI insights").disabled).toBe(true);
});

it("manages existing machine keys without creating another one", async () => {
  const revoke = vi.spyOn(api, "deleteAgent").mockResolvedValue({ ok: true });
  const agent = { id: "agent-1", name: "Spare laptop", createdAt: new Date().toISOString(), lastUsedAt: null };
  vi.mocked(api.agents).mockResolvedValueOnce({ agents: [agent] });
  vi.stubGlobal("confirm", () => true);
  await act(async () => root.render(<InsightsSetup hosted={hosted} feed={feed} onSave={save} initial="own" />));
  expect(document.body.textContent).toContain(agent.name);
  await act(async () => button("Revoke").click());
  expect(revoke).toHaveBeenCalledWith(session, 9068, agent.id);
  expect(document.body.textContent).not.toContain(agent.name);
  expect(save).not.toHaveBeenCalled();
});


it("enrolls a local AI-only computer for hybrid use without RunPod keys or a rental", async () => {
  const start = vi.spyOn(api, "runnerCommand");
  const gpu = machine(Date.now());
  const local = { ...gpu, runner: { ...gpu.runner!, insightsOnly: true } };
  await act(async () => root.render(<InsightsSetup feed={{...feed, gpus:[local]}} hosted={hosted} onSave={save} />));
  await choose(1);
  expect(button("Enable AI insights").disabled).toBe(true);
  await choose(0);
  expect(document.body.textContent).toContain("AI insights only");
  expect(document.body.textContent).not.toContain("SAM 3 access");
  await act(async () => button("Enable AI insights").click());
  expect(save).toHaveBeenCalledWith(true, "hybrid", "gpu-team-pc");
  expect(start).not.toHaveBeenCalled();
  const settings = toTeamSettings({ _id: "team-settings", gpuSource: "cloud", aiInsightsSetup: "hybrid", aiInsights: true });
  expect(settings?.aiInsights).toBe(true);
  await act(async () => root.render(<InsightsSetup key="resume" feed={{...feed, settings}} hosted={hosted} onSave={save} />));
  expect(toggle().checked).toBe(true);
});
