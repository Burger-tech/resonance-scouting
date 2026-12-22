import { useState } from "react";
import type { Write } from "../lib/events";
import { RATING_HINTS, STATUS_OPTIONS } from "../lib/scout";
import type { MatchReport } from "../lib/types";
import { PrimaryButton, SecondaryButton } from "./ui";

/** How long after saving a scout can fix their own report; after that it's a correction for an admin. */
export const FIX_WINDOW_MS = 30 * 60_000;

export const canFix = (r: MatchReport, now: number) => now - r.timestamp < FIX_WINDOW_MS;

/**
 * A scout fixing their own report soon after saving it: the team number, ratings,
 * status and notes. Saved as a correction, with the earlier values kept in history
 * like an admin's correction under Events → Reports.
 */
export function FixReport({ report, by, fix, onDone }: { report: MatchReport; by: string; fix: Write; onDone: () => void }) {
  const [robot, setRobot] = useState(report.robotNumber);
  const [auto, setAuto] = useState(report.autoPerformance);
  const [teleop, setTeleop] = useState(report.pointScoring);
  const [special, setSpecial] = useState(report.special);
  const [text, setText] = useState(report.text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = async () => {
    if (!/^[1-9]\d{0,4}$/.test(robot.trim())) return setError("Enter a team number.");
    setBusy(true);
    setError("");
    const before = JSON.stringify({
      robotNumber: report.robotNumber,
      autoPerformance: report.autoPerformance,
      pointScoring: report.pointScoring,
      special: report.special,
      text: report.text,
    });
    try {
      await fix(report.id, (current) => ({
        robotNumber: robot.trim(),
        autoPerformance: auto,
        pointScoring: teleop,
        special,
        text: text.trim(),
        history: [...(Array.isArray(current?.history) ? current.history : []), { by, at: Date.now(), before }],
      }));
      onDone();
    } catch (e) {
      setError((e as Error).message || "Couldn't save the fix.");
    } finally {
      setBusy(false);
    }
  };
  const rating = (label: string, value: string, set: (v: string) => void) => (
    <label>
      {label}
      <select value={value} onChange={(e) => set(e.target.value)}>
        {RATING_HINTS.map((h, i) => (
          <option key={h} value={String(i + 1)}>
            {i + 1} · {h}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <div className="fix-report work">
      <div className="work-grid">
        <label>
          Team
          <input value={robot} inputMode="numeric" onChange={(e) => setRobot(e.target.value.replace(/\D/g, ""))} />
        </label>
        {rating("Auto", auto, setAuto)}
        {rating("Teleop", teleop, setTeleop)}
        <label>
          Robot status
          <select value={special} onChange={(e) => setSpecial(e.target.value)}>
            {[...new Set([...STATUS_OPTIONS, report.special])].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
      </div>
      <label>
        Notes
        <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      {error && <p role="alert">{error}</p>}
      <div className="scout-actions-inline">
        <SecondaryButton onClick={onDone} disabled={busy}>
          Cancel
        </SecondaryButton>
        <PrimaryButton onClick={() => void save()} disabled={busy}>
          {busy ? "Saving…" : "Save fix"}
        </PrimaryButton>
      </div>
    </div>
  );
}
