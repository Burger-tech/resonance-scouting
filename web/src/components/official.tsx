/**
 * Numbers from outside the team's own scouting: Statbotics EPA, The Blue
 * Alliance's OPR and rank, and how our scouting compares with official scores.
 */
import { useMemo, useState, type FormEvent } from "react";
import { scoutingAccuracy, type AllianceCheck } from "../lib/accuracy";
import { formatEpa, type Epa } from "../lib/statbotics";
import { saveTbaKey, type TbaAccess } from "../lib/tba";
import { officialEvent, useTbaAccess, useTbaMatches, type OutsideNumbers, type Remote } from "../lib/useOfficial";
import type { ReportFeed } from "../lib/useReports";
import { Card, Field, PrimaryButton, Skeleton, TextAction, Tiles } from "./ui";

const one = (v: number | null | undefined) => (v === null || v === undefined ? "—" : v.toFixed(1));
const signed = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(1)}`;

/** Self-hosted only: a TBA read key kept in this browser. */
export function TbaKeyForm({ compact }: { compact?: boolean }) {
  const [key, setKey] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (key.trim()) saveTbaKey(key);
    setKey("");
  };
  return (
    <form className="card-body field-row" onSubmit={submit} style={compact ? { padding: 0 } : undefined}>
      <Field
        label="The Blue Alliance read key"
        type="password"
        autoComplete="off"
        value={key}
        onChange={setKey}
        hint="thebluealliance.com/account → Read API Keys. Saved in this browser only, for official scores, OPR and rankings."
      />
      <PrimaryButton type="submit" disabled={!key.trim()}>
        Save key
      </PrimaryButton>
    </form>
  );
}

/** A one-line reason TBA numbers are missing, with the key form when this browser can fix it. */
export function TbaNotice({ access, state }: { access: TbaAccess | null; state: Remote<unknown> }) {
  if (access?.kind === "none" && access.reason === "no-key") return <TbaKeyForm />;
  if (access?.kind === "none") return <div className="empty-note">Sign in to see The Blue Alliance's numbers.</div>;
  if (state.status !== "error") return null;
  return (
    <div className="card-body t-body-sm c-muted">
      {state.message}
      {access?.kind === "direct" && state.code === "unauthorized" && (
        <>
          {" "}
          <TextAction onClick={() => saveTbaKey("")}>Change key</TextAction>
        </>
      )}
    </div>
  );
}

/** Statbotics and TBA facts for one team, beside our own numbers on its page. */
export function OutsideCard({ team, outside }: { team: string; outside: OutsideNumbers }) {
  const { event, access, epa, standings } = outside;
  if (!event) return null;
  const e: Epa | undefined = epa.status === "ok" ? epa.data.get(team) : undefined;
  const s = standings.status === "ok" ? standings.data.get(team) : undefined;
  const rank = s?.rank;
  return (
    <Card title="Statbotics and The Blue Alliance" subtitle={`Official numbers for ${team} at ${event}`}>
      {epa.status === "loading" || standings.status === "loading" ? (
        <div className="card-body">
          <Skeleton height={64} />
        </div>
      ) : (
        <div className="card-body">
          <Tiles
            items={[
              {
                label: "EPA",
                value: epa.status === "ok" ? formatEpa(e?.total) : "—",
                note: epa.status === "ok" ? (e ? "expected points added" : "not at this event yet") : "Statbotics unavailable",
                accent: true,
              },
              { label: "Auto EPA", value: formatEpa(e?.auto), note: "Statbotics" },
              { label: "Teleop EPA", value: formatEpa(e?.teleop), note: "Statbotics" },
              { label: "Endgame EPA", value: formatEpa(e?.endgame), note: "Statbotics" },
              { label: "OPR", value: one(s?.opr?.opr), note: s?.opr?.ccwm != null ? `CCWM ${one(s.opr.ccwm)}` : "The Blue Alliance" },
              {
                label: "Event rank",
                value: rank ? `${rank.rank}` : "—",
                note: rank ? `of ${rank.of}${rank.wins !== null ? ` · ${rank.wins}-${rank.losses ?? 0}-${rank.ties ?? 0}` : ""}` : "The Blue Alliance",
              },
            ]}
          />
        </div>
      )}
      <TbaNotice access={access} state={standings} />
    </Card>
  );
}

/** Small "EPA · OPR" text for a team, for the strategy cards. */
export function outsideLine(team: string, outside: OutsideNumbers): string | null {
  const e = outside.epa.status === "ok" ? outside.epa.data.get(team) : undefined;
  const s = outside.standings.status === "ok" ? outside.standings.data.get(team) : undefined;
  const parts = [
    e?.total != null ? `EPA ${formatEpa(e.total)}` : null,
    s?.opr?.opr != null ? `OPR ${one(s.opr.opr)}` : null,
    s?.rank ? `Rank ${s.rank.rank}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

function AllianceCells({ a }: { a: AllianceCheck }) {
  return (
    <>
      <td className="c-silver">
        <span style={{ color: a.color === "red" ? "var(--alliance-red)" : "var(--alliance-blue)" }} aria-label={a.color === "red" ? "Red" : "Blue"}>
          ●
        </span>{" "}
        {a.teams.join(" ")}
      </td>
      <td className="num">{a.predicted === null ? (a.missing.length ? <span className="c-muted" title={`No rating for ${a.missing.join(", ")}`}>—</span> : "—") : a.predicted.toFixed(0)}</td>
      <td className="num" title={a.foulsRemoved ? "Without the foul points this alliance was given" : "TBA's breakdown has no foul points; this includes them"}>
        {a.official}
        {a.foulsRemoved ? "" : "*"}
      </td>
      <td className={`num ${a.outlier ? "c-warning" : ""}`}>
        {a.error === null ? "—" : signed(a.error)}
        {a.outlier && " ⚑"}
      </td>
      <td className="hide-sm c-muted">{a.scouts.join(", ") || "—"}</td>
    </>
  );
}

/** Our scouting against TBA's official qualification scores, per match and per scout. */
export function ScoutingAccuracy({ feed }: { feed: ReportFeed }) {
  const event = officialEvent(feed);
  const access = useTbaAccess();
  const matches = useTbaMatches(access, event);
  const [outliersOnly, setOutliersOnly] = useState(false);
  const report = useMemo(() => (matches.status === "ok" ? scoutingAccuracy(feed.reports, matches.data) : null), [matches, feed.reports]);

  if (!event) {
    return (
      <Card>
        <h2>Scouting accuracy</h2>
        <p>Needs a real FRC event key (such as 2026cocc) as the event in view. Demo and practice data have no official scores.</p>
      </Card>
    );
  }
  const rows = report?.matches.filter((m) => !outliersOnly || m.alliances.some((a) => a.outlier)) ?? [];
  return (
    <>
      <Card>
        <h2>Scouting accuracy</h2>
        <p>
          Each played qualification match at {event}, compared with The Blue Alliance's official score. Scouts rate robots from 1 to 5 rather than
          counting points, so an alliance's scouted total is its three robots' match composites added up, turned into points with one factor fitted to
          the whole event. Foul points are taken off the official score when TBA's breakdown has them (scores marked * still include them).
        </p>
        {matches.status === "loading" && <Skeleton height={64} />}
        {matches.status === "error" || access?.kind === "none" ? <TbaNotice access={access} state={matches} /> : null}
        {report && (
          <>
            <Tiles
              items={[
                { label: "Alliances compared", value: String(report.compared), note: report.incomplete ? `${report.incomplete} skipped, a robot not scouted` : "all three robots scouted" },
                { label: "Average miss", value: report.mae === null ? "—" : `${report.mae.toFixed(1)} pts`, note: "mean absolute error" },
                { label: "Spread", value: report.sd === null ? "—" : `±${report.sd.toFixed(1)}`, note: "standard deviation of errors" },
                { label: "Points per rating", value: report.factor === null ? "—" : report.factor.toFixed(1), note: "fitted factor for one composite point" },
              ]}
            />
            {report.matches.length === 0 && <p>No qualification matches have official scores yet.</p>}
          </>
        )}
      </Card>
      {report && report.scouts.length > 0 && (
        <Card title="By scout" subtitle="Alliances each scout covered a robot in. Bias above zero means their alliances came out higher than the official score.">
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Scout</th>
                  <th className="num">Alliances</th>
                  <th className="num">Average miss</th>
                  <th className="num">Bias</th>
                  <th className="num">Outliers</th>
                </tr>
              </thead>
              <tbody>
                {report.scouts.map((s) => (
                  <tr key={s.name}>
                    <td>
                      {s.name}
                      {s.flagged && (
                        <span className="c-warning" title="Average miss is well above the team's">
                          {" "}
                          ⚑ check
                        </span>
                      )}
                    </td>
                    <td className="num c-muted">{s.alliances}</td>
                    <td className={`num ${s.flagged ? "c-warning" : ""}`}>{s.mae.toFixed(1)}</td>
                    <td className="num c-silver">{signed(s.bias)}</td>
                    <td className="num">{s.outliers || <span className="c-muted">0</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      {report && report.matches.length > 0 && (
        <Card
          title="By match"
          subtitle="Scouted points against the official score. ⚑ marks errors more than two standard deviations from the rest."
          action={
            <button type="button" aria-pressed={outliersOnly} onClick={() => setOutliersOnly((v) => !v)}>
              Outliers only
            </button>
          }
        >
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Match</th>
                  <th>Alliance</th>
                  <th className="num">Scouted</th>
                  <th className="num">Official</th>
                  <th className="num">Error</th>
                  <th className="hide-sm">Scouts</th>
                </tr>
              </thead>
              <tbody>
                {rows.flatMap((m) =>
                  m.alliances.map((a, i) => (
                    <tr key={m.key + a.color} className={a.outlier ? "" : a.error === null ? "dim" : ""}>
                      {i === 0 && (
                        <td rowSpan={2}>
                          <a className="t-label-lg" href={`#/matches/${encodeURIComponent(m.label)}`}>
                            M{m.label}
                          </a>
                        </td>
                      )}
                      <AllianceCells a={a} />
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </>
  );
}
