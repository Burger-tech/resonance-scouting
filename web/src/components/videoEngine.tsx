import { useState } from "react";
import { ago } from "../lib/duration";
import { gpuOnline, matchName } from "../lib/teamdocs";
import type { CameraCheck, GpuStatus, RunnerCommand, VideoEngine } from "../lib/types";
import type { ReportFeed } from "../lib/useReports";
import type { RunnerControl } from "../pages/Gpu";
import { RobotPhoto } from "./photo";
import { Card, PrimaryButton, SecondaryButton } from "./ui";

/** Sends one command at a time and keeps what went wrong. */
function useSend(control: RunnerControl | undefined, runner: string) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (command: RunnerCommand) => {
    if (!control || busy) return false;
    setBusy(true);
    setError(null);
    try {
      await control.send(runner, command);
      return true;
    } catch (e) {
      setError((e as Error).message || "That didn't go through. Try again.");
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, send };
}

/** The camera position frc-vision-scout found, waiting for someone to say whether it's right. Nothing when there's none. */
export function CameraQuestion({ g, pictures, control }: { g: GpuStatus; pictures: CameraCheck[] | undefined; control?: RunnerControl }) {
  const camera = g.runner?.engine?.camera;
  const { busy, error, send } = useSend(control, g.runner?.id ?? "");
  const [answered, setAnswered] = useState<string | null>(null);
  if (!camera) return null;
  const event = camera.match.split("_")[0];
  if (answered === camera.fit) return <div className="card-body t-body-sm c-muted" role="status">Sent. The next match uses your answer.</div>;
  const picture = pictures?.find((p) => p.runner === g.runner!.id && p.fit === camera.fit);
  const answer = async (approve: boolean) => {
    if (await send({ action: "camera", fit: camera.fit, approve })) setAnswered(camera.fit);
  };
  return (
    <section className="card-body stack" aria-label={`Camera check for ${event}`}>
      <div className="t-title">Check the camera for {event}</div>
      <div className="t-body-sm c-silver">
        frc-vision-scout drew where it thinks the field is on a picture from {matchName(camera.match)}. In both enlarged ends, compare the drawn lines
        with the real walls, hubs and tags. If one end is clearly beside them, they don&apos;t fit, even if the other end looks right. Until someone
        answers, Parallax analyses every match.
      </div>
      {picture ? (
        <div className="camera-check">
          <RobotPhoto src={picture.image} alt={`Field lines drawn on ${matchName(camera.match)}`} />
          <div className="camera-ends">
            {(["left", "right"] as const).map((end) => (
              <figure key={end}>
                <img src={picture.image} alt={`The ${end} end, enlarged`} style={{ objectPosition: end }} />
                <figcaption className="t-body-sm c-muted">{end === "left" ? "Left end" : "Right end"}</figcaption>
              </figure>
            ))}
          </div>
        </div>
      ) : (
        <div className="t-body-sm c-muted" role="status">Waiting for the picture from {g.name}.</div>
      )}
      {!control || control.blocked ? (
        <div className="t-body-sm c-muted">A team admin has to answer this.</div>
      ) : (
        <div className="toolbar">
          <PrimaryButton disabled={busy || !picture} onClick={() => void answer(true)}>They fit</PrimaryButton>
          <SecondaryButton disabled={busy || !picture} onClick={() => void answer(false)}>They don&apos;t fit</SecondaryButton>
        </div>
      )}
      {error && <div className="t-body-sm c-warning" role="alert">{error}</div>}
    </section>
  );
}

const count = (n: number) => `${n} ${n === 1 ? "match" : "matches"}`;

function state(e: VideoEngine, name: string): string {
  if (e.state === "installing") return `${name} is installing it${e.message ? ` (${e.message.replace(/[.\s]+$/, "")})` : ""}. Parallax analyses every match until it's ready.`;
  if (e.state === "failed") return `It couldn't be installed on ${name}, so Parallax analyses every match. ${e.message ?? ""} It tries again in an hour.`;
  if (!e.supported) return `It only knows the 2026 game, so Parallax analyses ${e.event}.`;
  if (e.camera) return "Someone has to check the camera first.";
  if (!e.cameraReady) return `Installed on ${name}. It asks an admin to check the camera after an event's first match.`;
  return `In use for ${e.event}.`;
}

/** Which engine did what at this event, and why Parallax got the rest. */
export function EngineSummary({ g }: { g: GpuStatus }) {
  const e = g.runner?.engine;
  if (!e || e.choice !== "fvs") return null;
  const back = e.recent.filter((r) => r.engine === "parallax" && r.reason);
  return (
    <div className="machine-line">
      <strong>frc-vision-scout:</strong> {state(e, g.name)}
      {e.fvs + e.parallax > 0 && <span className="c-muted"> {count(e.fvs)} done by it, {count(e.parallax)} by Parallax.</span>}
      {back.length > 0 && (
        <details>
          <summary className="text-action">Why Parallax?</summary>
          <ul className="wizard-needs">
            {back.map((r) => (
              <li key={r.match}>{matchName(r.match)}: {r.reason}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** Settings: whether frc-vision-scout goes first, for each computer that runs Parallax on its own GPU. */
export function VideoEngineCard({ feed, control, now }: { feed: ReportFeed; control?: RunnerControl; now: number }) {
  const computers = feed.gpus.filter((g) => g.runner?.mode === "local" && !g.runner.insightsOnly);
  if (!computers.length) return null;
  const old = computers.filter((g) => !g.runner!.engine);
  return (
    <Card title="Video engine" subtitle="What analyses match videos on your own computer. Rented GPUs always use Parallax.">
      <div className="card-body stack">
        {computers.map((g) => <EngineSwitch key={g.id} g={g} control={control} online={gpuOnline(g, now)} now={now} />)}
        {old.length > 0 && <UpdateSteps names={old.map((g) => g.name)} />}
      </div>
      {computers.map((g) => <CameraQuestion key={g.id} g={g} pictures={feed.cameras} control={control} />)}
    </Card>
  );
}

/** How to unlock the switch for a computer whose runner is from before the engine. */
function UpdateSteps({ names }: { names: string[] }) {
  const one = names.length === 1;
  const where = one ? names[0] : "each computer you want to use";
  return (
    <section aria-label="How to update">
      <div className="t-label-lg">How to update {one ? names[0] : "a computer"}</div>
      <ol className="wizard-needs">
        <li>Turn on {where} and open <strong>Resonance Desktop</strong> on it.</li>
        <li>In the app, go to <strong>Settings → Check for updates</strong> and press <strong>Update now</strong>. You need version 2.2.0 or newer.</li>
        <li>On the app&apos;s <strong>Home</strong> page, press <strong>Start</strong> if the GPU runner is stopped.</li>
        <li>
          Leave the app open until it says <strong>The GPU runner was updated</strong>. That can take a few minutes, or longer if it&apos;s analysing a match:
          it finishes that first.
        </li>
        <li>Come back here. The switch unlocks by itself, usually within a minute.</li>
      </ol>
    </section>
  );
}

function EngineSwitch({ g, control, online, now }: { g: GpuStatus; control?: RunnerControl; online: boolean; now: number }) {
  const e = g.runner!.engine;
  const { busy, error, send } = useSend(control, g.runner!.id);
  const [wanted, setWanted] = useState<VideoEngine["choice"] | null>(null);
  // The computer has it: from here on show what it says, also when someone else changes it.
  if (wanted !== null && wanted === e?.choice) setWanted(null);
  const pending = !!e && wanted !== null && wanted !== e.choice;
  const on = (pending ? wanted : e?.choice) === "fvs";
  const blocked = !e || !control || !!control.blocked || !online;
  const flip = async () => {
    const engine = on ? "parallax" : "fvs";
    setWanted(engine);
    if (!(await send({ action: "engine", engine }))) setWanted(null);
  };
  return (
    <div className="stack">
      <label className={`mode-option${blocked ? " locked" : ""}`}>
        <input type="checkbox" role="switch" aria-label={`Use frc-vision-scout on ${g.name}`} checked={on} disabled={blocked || busy} onChange={() => void flip()} />
        <span className="mode-text">
          <span className="t-label-lg">Use frc-vision-scout when it&apos;s supported on {g.name} · Experimental</span>
          <span className="t-body-sm c-muted">
            Faster than Parallax, but it only knows the 2026 game and some broadcasts. Parallax still analyses every match it isn&apos;t sure of. Turning
            it on downloads about 7 GB and needs 25 GB of free space.
          </span>
        </span>
      </label>
      {!e ? (
        <div className="t-body-sm c-warning" role="status">
          Locked until {g.name} is updated. {online ? "It's online, but still runs the old version." : `It's offline, last seen ${ago(g.updatedAt, now)}.`}
        </div>
      ) : !online ? (
        <div className="t-body-sm c-muted">{g.name} is offline. To change this, turn it on, open Resonance Desktop and press Start.</div>
      ) : pending ? (
        <div className="t-body-sm c-muted" role="status">Sent. {g.name} picks it up within a few seconds, from its next match.</div>
      ) : e.choice === "fvs" ? (
        <div className={`t-body-sm ${e.state === "failed" ? "c-warning" : "c-muted"}`} role="status">{state(e, g.name)}</div>
      ) : null}
      {error && <div className="t-body-sm c-warning" role="alert">{error}</div>}
    </div>
  );
}
