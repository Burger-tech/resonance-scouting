import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ReportFeed } from "../lib/useReports";
import type { Outbox } from "../lib/useOutbox";
import { joinProblems, problemsOf, STATUS_OPTIONS, type OutboxDoc } from "../lib/scout";
import { Assembly, LiveAssembly, decodeReport, frames } from "../lib/transfer";
import type { MatchReport, PitReport } from "../lib/types";
import { formatReportTime, pluralize } from "../lib/stats";
import { matchName, removal, restoration } from "../lib/teamdocs";
import type { Write } from "../lib/events";

type Props = {
  feed: ReportFeed;
  outbox: Outbox;
  by: string;
  team: string;
  correct?: Write;
  transferable: boolean;
  now: number;
  /** Buttons beside the heading. */
  action?: ReactNode;
  run: (job: () => Promise<unknown>, message?: string) => void;
};
/** How long each code stays up while playing: long enough for a camera to catch it. */
const FRAME_MS = 900;
function QR({ doc }: { doc: OutboxDoc }) {
  const [index, setIndex] = useState(0);
  const canvas = useRef<HTMLCanvasElement>(null);
  const list = useMemo(() => frames(doc), [doc]);
  const [playing, setPlaying] = useState(list.length > 1);
  useEffect(() => {
    void import("qrcode").then((q) => {
      if (canvas.current) void q.toCanvas(canvas.current, list[index]!, { width: 440 });
    });
  }, [doc, index]);
  useEffect(() => {
    if (!playing || list.length < 2) return;
    const timer = setInterval(() => setIndex((i) => (i + 1) % list.length), FRAME_MS);
    return () => clearInterval(timer);
  }, [playing, list.length]);
  return (
    <div>
      <canvas ref={canvas} style={{ maxWidth: "100%", height: "auto" }} />
      <div className="work-row">
        <button disabled={!index || playing} onClick={() => setIndex(index - 1)}>
          Previous
        </button>
        {index + 1} / {list.length}
        <button disabled={index + 1 >= list.length || playing} onClick={() => setIndex(index + 1)}>
          Next
        </button>
        {list.length > 1 && <button onClick={() => setPlaying(!playing)}>{playing ? "Pause" : "Play all codes"}</button>}
      </div>
      {list.length > 1 && <small>Playing shows each code in turn. Point the receiving dashboard's camera scanner at it until every code is read.</small>}
    </div>
  );
}

/** Reads Resonance codes from the camera continuously, so a playing sender only needs pointing at. */
function LiveScanner({ onCode, onClose }: { onCode: (data: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState("");
  const last = useRef("");
  useEffect(() => {
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let stopped = false;
    const canvas = document.createElement("canvas");
    void (async () => {
      try {
        const { default: scan } = await import("jsqr");
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
        if (stopped) return stream.getTracks().forEach((t) => t.stop());
        const v = video.current!;
        v.srcObject = stream;
        await v.play();
        timer = setInterval(() => {
          if (!v.videoWidth) return;
          const scale = Math.min(1, 960 / Math.max(v.videoWidth, v.videoHeight));
          canvas.width = Math.round(v.videoWidth * scale);
          canvas.height = Math.round(v.videoHeight * scale);
          const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
          ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
          const hit = scan(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
          if (hit && hit.data !== last.current) {
            last.current = hit.data;
            onCode(hit.data);
          }
        }, 200);
      } catch (e) {
        setError(e instanceof DOMException && e.name === "NotAllowedError" ? "Camera access was blocked. Allow it in the browser, or photograph each code instead." : "No camera available. Photograph each code instead.");
      }
    })();
    return () => {
      stopped = true;
      if (timer) clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onCode]);
  return (
    <div>
      {error ? <p role="alert">{error}</p> : <video ref={video} muted playsInline style={{ width: "100%", maxWidth: 440, borderRadius: 10 }} />}
      <div className="work-row">
        <button onClick={onClose}>Stop camera</button>
      </div>
    </div>
  );
}
function QueuedReport({ doc }: { doc: OutboxDoc }) {
  const [open, setOpen] = useState(false);
  const download = () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([JSON.stringify(doc)], { type: "application/json" }));
    link.download = doc._id + ".json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        {doc.type === "pit" ? "Pit · " + doc.team : matchName(doc.matchNumber) + " · " + doc.robotNumber} · {doc.scouterName}
      </summary>
      <div className="work-row">
        <button onClick={download}>Download report file</button>
        {doc.type === "pit" && doc.photo && <small>File includes the robot photo.</small>}
      </div>
      {open && <QR doc={doc} />}
    </details>
  );
}
function Transfer({ outbox, team, feed, run }: Props) {
  const assembly = useRef(new Assembly());
  // The live scanner reads several reports in a row, so it keeps a set of parts per report.
  const live = useRef(new LiveAssembly(feed.event ?? "", team));
  useEffect(() => {
    live.current = new LiveAssembly(feed.event ?? "", team);
  }, [feed.event, team]);
  const [camera, setCamera] = useState(false);
  const [scanned, setScanned] = useState<OutboxDoc[]>([]);
  const [rejected, setRejected] = useState<{ id: string; reason: string }[]>([]);
  const [liveNote, setLiveNote] = useState("");
  const onLiveCode = useCallback((data: string) => {
    const result = live.current.add(data);
    if (!result) return;
    if ("progress" in result) setLiveNote(`Reading a report · ${result.progress} codes`);
    else if ("doc" in result) {
      setScanned((list) => [...list, result.doc]);
      setLiveNote("Report read.");
    } else setRejected((list) => [...list, result.rejected]);
  }, []);
  const [value, setValue] = useState(""),
    [pending, setPending] = useState<OutboxDoc>();
  const [busy, setBusy] = useState(false);
  const transfer = (job: () => Promise<void>, message: string) => {
    setBusy(true);
    run(async () => {
      try {
        await job();
      } finally {
        setBusy(false);
      }
    }, message);
  };
  const reset = () => {
    assembly.current = new Assembly();
    setValue("");
    setPending(undefined);
  };
  return (
    <details className="event-more" open={outbox.pending.length > 0 || undefined}>
      <summary>Move reports without a connection</summary>
      {outbox.pending.length > 0 && (
        <>
          <div className="work-row">
            <strong>{outbox.pending.length} waiting to upload</strong>
            <button disabled={outbox.sending} onClick={outbox.retry}>
              {outbox.sending ? "Uploading…" : "Retry now"}
            </button>
          </div>
          {outbox.error && <p role="alert">{outbox.error}</p>}
          <p>Open a report to show its QR codes or download a file. Files are quicker for reports with photos.</p>
          {outbox.pending.map((doc) => (
            <QueuedReport key={doc._id} doc={doc} />
          ))}
        </>
      )}
      <h3>Receive a report</h3>
      <p>
        Scan a playing code with the camera, choose a report file, or photograph each QR code. Check the scout and robot before importing.
        The original device can still sync later.
      </p>
      <div className="work-row">
        <button disabled={busy} onClick={() => setCamera(!camera)}>
          {camera ? "Stop camera" : "Scan with camera"}
        </button>
        {liveNote && <span role="status">{liveNote}</span>}
      </div>
      {camera && <LiveScanner onCode={onLiveCode} onClose={() => setCamera(false)} />}
      {rejected.length > 0 && (
        <div className="work-row" role="alert">
          <span>
            Not imported: {rejected.map((r) => `${r.id} (${r.reason})`).join("; ")}
          </span>
          <button onClick={() => setRejected([])}>Dismiss</button>
        </div>
      )}
      {scanned.length > 0 && (
        <div className="work-row">
          <span>
            Read {scanned.length === 1 ? "1 report" : `${scanned.length} reports`}:{" "}
            {scanned.map((d) => (d.type === "pit" ? "Pit " + d.team : matchName(d.matchNumber) + " · " + d.robotNumber) + " (" + d.scouterName + ")").join(", ")}
          </span>
          <button
            disabled={busy}
            onClick={() => {
              // Reports read while these upload stay listed for the next import.
              const batch = scanned;
              transfer(async () => {
                for (const doc of batch) await outbox.submit(doc);
                setScanned((list) => list.filter((d) => !batch.includes(d)));
              }, "Reports accepted. Check the upload queue for sync status.");
            }}
          >
            Import {scanned.length === 1 ? "it" : `all ${scanned.length}`}
          </button>
          <button
            disabled={busy}
            onClick={() => {
              live.current.forget(scanned.map((d) => d._id));
              setScanned([]);
            }}
          >
            Discard
          </button>
        </div>
      )}
      <fieldset className="work-grid" disabled={busy || !!pending}>
        <label>
          Choose report file
          <input
            type="file"
            accept=".json,application/json"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              e.target.value = "";
              reset();
              transfer(async () => {
                if (file.size > 1024 * 1024) throw Error("Choose a single report file under 1 MB.");
                setPending(decodeReport(await file.text(), feed.event ?? "", team));
              }, "File ready for review.");
            }}
          />
        </label>
        <label>
          Scan code
          <input
            type="file"
            accept="image/*"
            capture="environment"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              e.target.value = "";
              setPending(undefined);
              transfer(async () => {
                const { default: scan } = await import("jsqr");
                const bitmap = await createImageBitmap(file);
                const canvas = document.createElement("canvas");
                const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
                canvas.width = bitmap.width * scale;
                canvas.height = bitmap.height * scale;
                const ctx = canvas.getContext("2d")!;
                ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
                bitmap.close();
                const hit = scan(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
                if (!hit) throw Error("No QR detected. Try again closer to the screen.");
                const result = assembly.current.add(hit.data);
                setValue(result.progress ?? "");
                if (result.value) setPending(decodeReport(result.value, feed.event ?? "", team));
              }, "Code read.");
            }}
          />
        </label>
      </fieldset>
      <div className="work-row">
        {value && <span role="status">{value} codes read</span>}
        {pending && (
          <button
            disabled={busy}
            onClick={() =>
              transfer(async () => {
                await outbox.submit(pending);
                reset();
              }, "Report accepted. Check the upload queue for sync status.")
            }
          >
            Import {pending.scouterName} ·{" "}
            {pending.type === "pit" ? "Pit " + pending.team : matchName(pending.matchNumber) + " · " + pending.robotNumber}
          </button>
        )}
        {(value || pending) && (
          <button disabled={busy} onClick={reset}>
            {pending ? "Cancel" : "Reset scanner"}
          </button>
        )}
      </div>
    </details>
  );
}
const reportTitle = (r: MatchReport | PitReport) =>
  ("robotNumber" in r ? matchName(r.matchNumber) + " · " + r.robotNumber : "Pit · " + r.team) + " · " + r.scouterName;
/** What the forms call each field. */
const FIELD_NAMES: Record<string, string> = {
  matchNumber: "Match",
  robotNumber: "Team",
  autoPerformance: "Auto, 1 to 5",
  pointScoring: "Teleop, 1 to 5",
  text: "Notes",
  scouterName: "Scout",
  team: "Team",
  drivetrain: "Drivetrain",
  weightLb: "Weight, lb",
  autoStarts: "Auto starts, separated by commas",
  autoRoutines: "Auto routines",
  scoring: "Scoring",
  endgame: "Endgame",
  notes: "Notes",
};
function Editor({ report, correct, by, run, now }: { report: MatchReport | PitReport } & Pick<Props, "correct" | "by" | "run" | "now">) {
  const [open, setOpen] = useState(false);
  const match = "robotNumber" in report;
  const fields = match
    ? ["matchNumber", "robotNumber", "autoPerformance", "pointScoring", "special", "text", "scouterName"]
    : ["team", "drivetrain", "weightLb", "autoStarts", "autoRoutines", "scoring", "endgame", "notes", "scouterName"];
  const values = Object.fromEntries(fields.map((k) => [k, Reflect.get(report, k)]));
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <strong>{match ? `${matchName(Reflect.get(report, "matchNumber"))} · ${Reflect.get(report, "robotNumber")}` : `Pit · ${Reflect.get(report, "team")}`}</strong>
        <span className="c-muted">{report.scouterName}</span>
        {!!report.history?.length && <span className="c-muted">{pluralize(report.history.length, "correction")}</span>}
        <time className="c-muted">{formatReportTime(report.timestamp, now)}</time>
      </summary>
      {open && (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              run(async () => {
                const next: Record<string, unknown> = Object.fromEntries(fields.map((k) => [k, String(f.get(k)).trim()]));
                if (!/^[1-9]\d{0,4}$/.test(String(next.robotNumber ?? next.team)) || !next.scouterName)
                  throw Error("Enter a team number and scout name.");
                if (match) {
                  next.special = joinProblems(f.getAll("problem").map(String));
                  next.defense = f.get("defense") === "on" || undefined;
                  if (!next.matchNumber || !["autoPerformance", "pointScoring"].every((k) => /^[1-5]$/.test(String(next[k]))))
                    throw Error("Enter a match and ratings from 1 to 5.");
                } else {
                  next.weightLb = next.weightLb ? Number(next.weightLb) : null;
                  if (next.weightLb !== null && !(Number(next.weightLb) > 0 && Number(next.weightLb) < 1000))
                    throw Error("Invalid weight.");
                  next.autoStarts = String(next.autoStarts)
                    .split(",")
                    .map((x) => x.trim())
                    .filter(Boolean);
                }
                const answers = Object.fromEntries(Object.keys(report.answers ?? {}).map((k, i) => [k, String(f.get("answer" + i))]));
                await correct?.(report.id, {
                  ...next,
                  answers,
                  _rev: report.rev,
                  history: [
                    ...(report.history ?? []),
                    { by, at: Date.now(), before: JSON.stringify({ ...values, ...(match && { defense: !!Reflect.get(report, "defense") }), answers: report.answers }) },
                  ],
                });
              });
            }}
          >
            <fieldset disabled={!correct} className="work-grid">
              {[...fields.filter((k) => k !== "special"), ...fields.filter((k) => k === "special")].map((k) =>
                k === "special" ? (
                  <fieldset key={k} className="fix-status">
                    <legend>Problems</legend>
                    {[...new Set([...STATUS_OPTIONS.slice(1), ...problemsOf(String(values[k] ?? ""))])].map((p) => (
                      <label key={p}>
                        <input type="checkbox" name="problem" value={p} defaultChecked={problemsOf(String(values[k] ?? "")).includes(p)} /> {p}
                      </label>
                    ))}
                  </fieldset>
                ) : (
                  <label key={k}>
                    {FIELD_NAMES[k]}
                    <input name={k} maxLength={k === "matchNumber" ? 12 : undefined} defaultValue={values[k] ?? ""} />
                  </label>
                ),
              )}
              {match && (
                <label>
                  <input type="checkbox" name="defense" defaultChecked={!!Reflect.get(report, "defense")} /> Played heavy defense
                </label>
              )}
              {Object.entries(report.answers ?? {}).map(([k, v], i) => (
                <label key={k}>
                  {k}
                  <input name={"answer" + i} defaultValue={v} />
                </label>
              ))}
            </fieldset>
            {correct && (
              <div className="work-row">
                <button>Save correction</button>
                <button
                  type="button"
                  onClick={() => run(() => correct(report.id, removal(report, by)), "Report removed. You can restore it under Removed reports.")}
                >
                  Remove report
                </button>
              </div>
            )}
          </form>
          {report.history?.map((h) => (
            <p key={h.at}>
              {new Date(h.at).toLocaleString()} · {h.by} · Previous values {h.before}
            </p>
          ))}
        </>
      )}
    </details>
  );
}
function Removed({ feed, correct, run }: Props) {
  if (!feed.removed?.length) return null;
  return (
    <details className="event-more">
      <summary>Removed reports ({feed.removed.length})</summary>
      <p>These don't count anywhere. Restoring one puts it back as it was.</p>
      {[...feed.removed]
        .sort((a, b) => b.removed.at - a.removed.at)
        .map((r) => (
          <div className="work-row" key={r.id}>
            <strong>{reportTitle(r)}</strong>
            Removed by {r.removed.by} · {new Date(r.removed.at).toLocaleString()}
            {correct && <button onClick={() => run(() => correct(r.id, restoration(r)), "Report restored.")}>Restore</button>}
          </div>
        ))}
    </details>
  );
}
const SHOWN = 30;
export function ReportTools(props: Props) {
  const [query, setQuery] = useState("");
  const [all, setAll] = useState(false);
  const term = query.trim().toLowerCase();
  const reports = [...props.feed.reports, ...props.feed.pits]
    .filter((r) =>
      [r.scouterName, ...("matchNumber" in r ? [matchName(r.matchNumber) + " " + r.robotNumber, "M" + r.matchNumber, r.robotNumber] : ["Pit " + r.team, r.team])].some((field) =>
        field.toLowerCase().includes(term),
      ),
    )
    .sort((a, b) => b.timestamp - a.timestamp);
  return (
    <>
      <section>
        <div className="event-part">
          <h3>Report history</h3>
          {props.action}
        </div>
        <input
          type="search"
          aria-label="Search report history"
          placeholder="Match, team or scout"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {!reports.length && <p role="status">{term ? "No matching reports." : "No synced reports for this event yet."}</p>}
        <div className="report-list">
          {(all ? reports : reports.slice(0, SHOWN)).map((r) => (
            <Editor key={r.id + r.rev} report={r} {...props} />
          ))}
        </div>
        {reports.length > SHOWN && !all && <button onClick={() => setAll(true)}>Show all {reports.length} reports</button>}
      </section>
      {props.transferable && <Transfer {...props} />}
      <Removed {...props} />
    </>
  );
}
