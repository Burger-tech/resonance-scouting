import type { ReactNode } from "react";
import { ago, duration } from "../lib/duration";
import { href } from "../lib/router";
import { pluralize } from "../lib/stats";
import { matchName } from "../lib/teamdocs";
import type { VideoBoard, VideoState } from "../lib/videos";

/** How each state reads after its count, in the order the key lists them. */
const STATES: [VideoState, string][] = [
  ["done", "analysed"],
  ["working", "being analysed"],
  ["failed", "failed"],
  ["waiting", "played, waiting"],
  ["upcoming", "not played yet"],
];
const SAYS = new Map(STATES);

/** Every match of the event as a small frame, with what Parallax is on right now above them. */
export function Videos({
  board,
  title,
  idle,
  now,
  linked,
}: {
  board: VideoBoard;
  title?: string;
  idle: { title: string; detail?: ReactNode };
  now: number;
  /** Whether the match pages are showing this event. They'd open another event's match otherwise. */
  linked: boolean;
}) {
  const { cells, jobs, counts, done, of, each, behind, latest, sent } = board;
  const pace = [
    each !== null && `${duration(each)} a match`,
    behind !== null && counts.waiting > 0 && `about ${duration(behind)} to catch up`,
  ].filter(Boolean);
  return (
    <section className="card flush videos" aria-label="Match videos">
      <div className="videos-top">
        <div className="videos-now" role="status">
          {jobs.length ? (
            jobs.map((j) => {
              const percent = j.progress === null ? null : `${Math.round(j.progress * 100)}%`;
              return (
                <div className="video-job" key={j.match}>
                  <div className="video-match">{matchName(j.match)}</div>
                  <div className="video-job-main">
                    <div className="t-label-lg">
                      {j.message ?? "Being analysed"}
                      {jobs.length > 1 && <span className="c-muted"> on {j.machine}</span>}
                    </div>
                    {j.progress !== null && (
                      <div className="meter-track" aria-hidden="true">
                        <div className="meter-fill" style={{ width: percent! }} />
                      </div>
                    )}
                    {percent && (
                      <div className="t-body-sm c-silver tabular">
                        {percent}
                        {j.left !== null && `, about ${duration(j.left)} left`}
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          ) : (
            <div className="videos-idle">
              <div>{idle.title}</div>
              {idle.detail && <p className="t-body c-muted">{idle.detail}</p>}
            </div>
          )}
        </div>
        {(of !== null || done > 0) && (
          <div className="videos-total">
            <div>
              <b>{done}</b> {of !== null ? `of ${pluralize(of, "match", "matches")}` : done === 1 ? "match" : "matches"} analysed
            </div>
            {title && <div className="t-body-sm c-muted">{title}</div>}
            {pace.length > 0 && <div className="t-body-sm c-muted">{pace.join(", ")}</div>}
          </div>
        )}
      </div>

      {cells.length > 0 && (
        <div className="videos-frames">
          <ol className="frames">
            {cells.map(({ match, state }) => {
              const label = `${matchName(match)}, ${SAYS.get(state)}`;
              return (
                <li key={match}>
                  {state === "done" && linked ? (
                    <a className="frame done" href={href({ name: "matches", match })} aria-label={label}>
                      {matchName(match)}
                    </a>
                  ) : (
                    <span className={`frame ${state}`} title={label}>
                      {matchName(match)}
                      <span className="sr-only">, {SAYS.get(state)}</span>
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
          <div className="frames-key t-body-sm">
            {STATES.filter(([s]) => counts[s] > 0).map(([s, text]) => (
              <span key={s}>
                <i className={`frame ${s}`} aria-hidden="true" />
                {counts[s]} {text}
              </span>
            ))}
          </div>
        </div>
      )}

      {sent?.error && (
        <div className="videos-problem c-warning" role="status">
          Results didn&apos;t reach the team {ago(sent.at, now)}: {sent.error}
        </div>
      )}

      {latest.length > 0 && (
        <details className="readings">
          <summary className="t-label-lg">
            Latest videos{sent && !sent.error && <span className="c-muted">. Results last sent {ago(sent.at, now)}</span>}
          </summary>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Match</th>
                  <th>Result</th>
                  <th className="num">Took</th>
                  <th className="num">Finished</th>
                </tr>
              </thead>
              <tbody>
                {latest.map((r) => (
                  <tr key={`${r.match}-${r.machine}-${r.at}`}>
                    <td className="t-label-lg">{matchName(r.match)}</td>
                    <td className={r.result === "failed" ? "c-warning" : "c-silver"}>{r.result === "failed" ? "Failed" : r.result === "done" ? "Analysed" : r.status || "—"}</td>
                    <td className="num">{r.ms !== null ? duration(r.ms) : "—"}</td>
                    <td className="num c-muted">{r.at ? ago(r.at, now) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </section>
  );
}
