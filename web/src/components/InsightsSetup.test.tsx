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
const choose = async (source: string) => act(async () => document.querySelector<HTMLInputElement>(`input[type="radio"][value="${source}"]`)!.click());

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
  await choose("hybrid");
  for (const ext of [".exe", ".deb", ".pkg.tar.zst"]) expect(document.querySelector(`a[href$="${ext}"]`)).toBeTruthy();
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
  await choose("own");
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
  await choose("cloud");
  expect(button("Enable AI insights").disabled).toBe(true);
  await render(true);
  await act(async () => button("Enable AI insights").click());
  expect(save).toHaveBeenCalledWith(true, "cloud", undefined);
  expect(start).not.toHaveBeenCalled();
});

it("sets up a Claude or OpenAI key without a GPU, and never offers it before the runner can use it", async () => {
  const models = { anthropic: [{ id: "claude-opus-5-5", name: "Claude Opus 5.5", price: [4, 20] as [number, number] }], openai: [] };
  const saved = { provider: "anthropic" as const, model: "claude-opus-5-5", last4: "1234", updatedAt: 1, updatedBy: "Ada" };
  vi.spyOn(api, "aiKey").mockResolvedValue({ models, saved: null });
  const put = vi.spyOn(api, "saveAiKey").mockResolvedValue({ models, saved });
  const render = (apiInsights: boolean) => {
    const cloud = { info: { online: true, gpus: [], maxPods: 1, maxHours: 10, apiInsights }, keys: null, prices: null, pricesError: null, setKeys() {}, reloadKeys() {} };
    return act(async () => root.render(<InsightsSetup hosted={{ ...hosted, cloud }} feed={feed} onSave={save} />));
  };
  await render(false);
  expect(document.querySelectorAll('input[type="radio"]')).toHaveLength(5);
  await render(true);
  await choose("api");
  expect(button("Enable AI insights").disabled).toBe(true);
  expect(button("Use for Parallax only")).toBeUndefined();
  const input = document.querySelector<HTMLInputElement>('input[type="password"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, " sk-ant-api03-secret ");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Check and save").click());
  expect(put).toHaveBeenCalledWith(session, 9068, { provider: "anthropic", model: "claude-opus-5-5", key: "sk-ant-api03-secret" });
  expect(document.body.innerHTML).not.toContain("sk-ant-api03-secret");
  await act(async () => button("Enable AI insights").click());
  expect(save).toHaveBeenCalledWith(true, "api", undefined);
  const settings = toTeamSettings({ _id: "team-settings", gpuSource: "own", aiInsightsSetup: "api", aiInsights: true });
  expect(settings).toMatchObject({ aiInsights: true, aiInsightsSetup: "api", gpuSource: "own" });
});

it("connects a computer signed in to ChatGPT or Claude, with no GPU steps", async () => {
  const gpu = machine(Date.now());
  const pc = { ...gpu, id: "gpu-laptop-account", role: "insights", runner: null, insights: { ...gpu.insights!, state: "off" as const, installed: true, provider: "openai" as const, via: "chatgpt" as const } };
  const render = (gpus: (typeof gpu)[], more = {}) => act(async () => root.render(<InsightsSetup hosted={hosted} feed={{ ...feed, gpus, ...more }} onSave={save} />));
  await render([gpu]);
  await choose("account");
  expect(document.body.textContent).toContain("Use an AI account");
  expect(document.body.textContent).not.toMatch(/VRAM|WSL drive|SAM 3/);
  expect(button("Enable AI insights").disabled).toBe(true);
  await render([gpu, pc]);
  expect(document.body.textContent).toContain("signed in to ChatGPT");
  await act(async () => button("Enable AI insights").click());
  expect(save).toHaveBeenCalledWith(true, "account", "gpu-laptop-account");
  const settings = toTeamSettings({ _id: "team-settings", gpuSource: "cloud", aiInsightsSetup: "account", aiInsights: true });
  expect(settings).toMatchObject({ aiInsights: true, aiInsightsSetup: "account" });
  await render([pc], { settings });
  expect(toggle().checked).toBe(true);
});

it("runs Parallax on the team's own GPU with an account for rankings, from one choice", async () => {
  const gpu = machine(Date.now());
  const pc = { ...gpu, id: "gpu-team-pc-account", role: "insights", runner: null, insights: { ...gpu.insights!, provider: "anthropic" as const, via: "claude" as const } };
  const render = (gpus: (typeof gpu | typeof pc)[], settings: ReturnType<typeof toTeamSettings> = null) =>
    act(async () => root.render(<InsightsSetup hosted={hosted} feed={{ ...feed, gpus, settings }} onSave={save} onSaveSource={async () => {}} />));
  await render([pc]);
  await choose("split");
  expect(document.body.textContent).toContain("Match video and an AI account");
  expect(button("Use for Parallax only")).toBeUndefined();
  // Both halves have to be there, and a local AI-only computer can't analyse video.
  expect(button("Enable AI insights").disabled).toBe(true);
  await render([gpu]);
  expect(button("Enable AI insights").disabled).toBe(true);
  await render([pc, { ...gpu, runner: { ...gpu.runner!, insightsOnly: true } }]);
  expect(button("Enable AI insights").disabled).toBe(true);
  await render([gpu, pc]);
  await act(async () => button("Enable AI insights").click());
  expect(save).toHaveBeenCalledWith(true, "account", "gpu-team-pc-account", "own");
  const settings = toTeamSettings({ _id: "team-settings", gpuSource: "own", aiInsightsSetup: "account", aiInsights: true });
  await render([gpu, pc], settings);
  expect(toggle().checked).toBe(true);
  expect(document.querySelector<HTMLInputElement>('input[value="split"]')!.checked).toBe(true);
  // The account alone says that it moves video, then does.
  await choose("account");
  expect(document.body.textContent).toContain("switches match video to RunPod");
  await act(async () => button("Enable AI insights").click());
  expect(save).toHaveBeenLastCalledWith(true, "account", "gpu-team-pc-account", "cloud");
});

it("self-hosted, keeps the key on the agent's computer and waits for that agent", async () => {
  const local = { url: "http://192.168.1.20:5984", db: "scouting", teamNumber: "9068" };
  const gpu = machine(Date.now());
  const render = (gpus: typeof gpu[]) => act(async () => root.render(<InsightsSetup local={local} feed={{ ...feed, gpus }} onSave={save} />));
  await render([gpu]);
  await choose("api");
  expect(document.querySelector('input[type="password"]')).toBeNull();
  expect(document.body.textContent).toContain("--couch 'http://192.168.1.20:5984/' --db 'scouting' --no-parallax");
  expect(button("Enable AI insights").disabled).toBe(true);
  await render([{ ...gpu, runner: null, insights: { ...gpu.insights!, state: "off", provider: "anthropic" } }]);
  await act(async () => button("Enable AI insights").click());
  expect(save).toHaveBeenCalledWith(true, "api", undefined);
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
  const at = new Date().toISOString();
  const agent = { id: "agent-1", name: "Spare laptop", createdAt: at, lastUsedAt: at };
  vi.mocked(api.agents)
    .mockResolvedValueOnce({ agents: [agent] })
    .mockResolvedValueOnce({ agents: [], revoked: [{ ...agent, revokedAt: at, revokedBy: "Ada" }] });
  const confirm = vi.fn(() => true);
  vi.stubGlobal("confirm", confirm);
  await act(async () => root.render(<InsightsSetup hosted={hosted} feed={feed} onSave={save} initial="own" />));
  expect(document.body.textContent).toContain(agent.name);
  await act(async () => button("Revoke").click());
  expect(revoke).toHaveBeenCalledWith(session, 9068, agent.id);
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("using this key right now"));
  expect(document.body.textContent).toContain("Spare laptop: revoked by Ada");
  expect(save).not.toHaveBeenCalled();
});


it("enrolls a local AI-only computer for hybrid use without RunPod keys or a rental", async () => {
  const start = vi.spyOn(api, "runnerCommand");
  const gpu = machine(Date.now());
  const local = { ...gpu, runner: { ...gpu.runner!, insightsOnly: true } };
  await act(async () => root.render(<InsightsSetup feed={{...feed, gpus:[local]}} hosted={hosted} onSave={save} />));
  await choose("own");
  expect(button("Enable AI insights").disabled).toBe(true);
  await choose("hybrid");
  expect(document.body.textContent).toContain("choose Local AI");
  expect(document.body.textContent).not.toContain("SAM 3 access");
  await act(async () => button("Enable AI insights").click());
  expect(save).toHaveBeenCalledWith(true, "hybrid", "gpu-team-pc");
  expect(start).not.toHaveBeenCalled();
  const settings = toTeamSettings({ _id: "team-settings", gpuSource: "cloud", aiInsightsSetup: "hybrid", aiInsights: true });
  expect(settings?.aiInsights).toBe(true);
  await act(async () => root.render(<InsightsSetup key="resume" feed={{...feed, settings}} hosted={hosted} onSave={save} />));
  expect(toggle().checked).toBe(true);
});
