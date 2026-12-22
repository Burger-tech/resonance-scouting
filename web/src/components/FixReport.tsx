import { useState } from "react";
import type { Write } from "../lib/events";
import { joinProblems, problemsOf, RATING_HINTS, STATUS_OPTIONS } from "../lib/scout";
import { canonicalNumber } from "../lib/couch";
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
  // The report as it was when the form opened; a newer copy from someone else stops the save.
  const [opened] = useState(report);
  const [robot, setRobot] = useState(report.robotNumber);
  const [auto, setAuto] = useState(report.autoPerformance);
  const [teleop, setTeleop] = useState(report.pointScoring);
  const [problems, setProblems] = useState(problemsOf(report.special));
  const [defense, setDefense] = useState(!!report.defense);
  const [text, setText] = useState(report.text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = async () => {
    const team = canonicalNumber(robot.trim());
    if (!/^[1-9]\d{0,4}$/.test(team)) return setError("Enter a team number.");
    setBusy(true);
    setError("");
    const before = JSON.stringify({
      robotNumber: opened.robotNumber,
      autoPerformance: opened.autoPerformance,
      pointScoring: opened.pointScoring,
      special: opened.special,
      defense: !!opened.defense,
      text: opened.text,
    });
    try {
      await fix(opened.id, (current) => ({
        ...(opened.rev && { _rev: opened.rev }),
        robotNumber: team,
        autoPerformance: auto,
        pointScoring: teleop,
        special: joinProblems(problems),
        defense: defense || undefined,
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
      </div>
      <fieldset className="fix-status">
        <legend>Robot status</legend>
        {STATUS_OPTIONS.slice(1).map((p) => (
          <label key={p}>
            <input
              type="checkbox"
              checked={problems.includes(p)}
              onChange={(e) => setProblems(e.target.checked ? [...problems, p] : problems.filter((x) => x !== p))}
            />
            {p}
          </label>
        ))}
        <label>
          <input type="checkbox" checked={defense} onChange={(e) => setDefense(e.target.checked)} />
          Played heavy defense
        </label>
      </fieldset>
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
