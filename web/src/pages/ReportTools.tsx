import { useEffect, useMemo, useRef, useState } from "react";
import { Card } from "../components/ui";
import type { ReportFeed } from "../lib/useReports";
import type { Outbox } from "../lib/useOutbox";
import { STATUS_OPTIONS, type OutboxDoc } from "../lib/scout";
import { Assembly, decodeReport, frames } from "../lib/transfer";
import type { MatchReport, PitReport } from "../lib/types";
import type { Write } from "../lib/events";

type Props = {
  feed: ReportFeed;
  outbox: Outbox;
  by: string;
  team: string;
  correct?: Write;
  transferable: boolean;
  run: (job: () => Promise<unknown>, message?: string) => void;
};
function QR({ doc }: { doc: OutboxDoc }) {
  const [index, setIndex] = useState(0);
  const canvas = useRef<HTMLCanvasElement>(null);
  const list = useMemo(() => frames(doc), [doc]);
  useEffect(() => {
    void import("qrcode").then((q) => {
      if (canvas.current) void q.toCanvas(canvas.current, list[index]!, { width: 440 });
    });
  }, [doc, index]);
  return (
    <div>
      <canvas ref={canvas} style={{ maxWidth: "100%", height: "auto" }} />
      <div className="work-row">
        <button disabled={!index} onClick={() => setIndex(index - 1)}>
          Previous
        </button>
        {index + 1} / {list.length}
        <button disabled={index + 1 >= list.length} onClick={() => setIndex(index + 1)}>
          Next
        </button>
      </div>
    </div>
  );
}
function Transfer({ outbox, team, feed, run }: Props) {
  const assembly = useRef(new Assembly());
  const [value, setValue] = useState(""),
    [pending, setPending] = useState<OutboxDoc>();
  return (
    <Card>
      <h2>Transfer by QR</h2>
      <p>
        On the receiving device, take a photo of each code in the set. Confirm the scout and robot before importing. The original device can
        still sync later.
      </p>
      {outbox.pending.map((d) => (
        <details key={d._id}>
          <summary>
            {d.type} · {d._id}
          </summary>
          <QR doc={d} />
        </details>
      ))}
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
            run(async () => {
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
              setValue(result.progress ?? "Complete");
              if (result.value) setPending(decodeReport(result.value, feed.event ?? "", team));
            }, "Code read.");
          }}
        />
      </label>
      {value}
      {pending && (
        <button
          onClick={() =>
            run(async () => {
              await outbox.submit(pending);
              setPending(undefined);
              setValue("");
            }, "Report accepted. Check the upload queue for sync status.")
          }
        >
          Import {pending.scouterName} ·{" "}
          {pending.type === "pit" ? "Pit " + pending.team : "M" + pending.matchNumber + " · " + pending.robotNumber}
        </button>
      )}
    </Card>
  );
}
function Editor({ report, correct, by, run }: { report: MatchReport | PitReport } & Pick<Props, "correct" | "by" | "run">) {
  const [open, setOpen] = useState(false);
  const match = "robotNumber" in report;
  const fields = match
    ? ["matchNumber", "robotNumber", "autoPerformance", "pointScoring", "special", "text", "scouterName"]
    : ["team", "drivetrain", "weightLb", "autoStarts", "autoRoutines", "scoring", "endgame", "notes", "scouterName"];
  const values = Object.fromEntries(fields.map((k) => [k, Reflect.get(report, k)]));
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        {match ? "M" + report.matchNumber + " · " + report.robotNumber : "Pit · " + report.team} · {report.scouterName} ·{" "}
        {report.history?.length ?? 0} corrections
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
                  if (!next.matchNumber || !["autoPerformance", "pointScoring"].every((k) => /^[1-5]$/.test(String(next[k]))))
                    throw Error("Enter a match and ratings from 1 to 5.");
                } else {
                  next.weightLb = next.weightLb ? Number(next.weightLb) : null;
                  if (next.weightLb !== null && !(Number(next.weightLb) > 0 && Number(next.weightLb) < 1000)) throw Error("Invalid weight.");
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
                  history: [...(report.history ?? []), { by, at: Date.now(), before: JSON.stringify({ ...values, answers: report.answers }) }],
                });
              });
            }}
          >
            <fieldset disabled={!correct} className="work-grid">
              {fields.map((k) => (
                <label key={k}>
                  {k.replace(/[A-Z]/g, (c) => " " + c.toLowerCase())}
                  {k === "special" ? (
                    <select name={k} defaultValue={values[k]}>
                      {[...new Set([...STATUS_OPTIONS, values[k]])].map((s) => (
                        <option key={s}>{s}</option>
                      ))}
                    </select>
                  ) : (
                    <input name={k} maxLength={k === "matchNumber" ? 12 : undefined} defaultValue={values[k] ?? ""} />
                  )}
                </label>
              ))}
              {Object.entries(report.answers ?? {}).map(([k, v], i) => (
                <label key={k}>
                  {k}
                  <input name={"answer" + i} defaultValue={v} />
                </label>
              ))}
            </fieldset>
            {correct && <button>Save correction</button>}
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
export function ReportTools(props: Props) {
  const [query, setQuery] = useState("");
  const reports = [...props.feed.reports, ...props.feed.pits]
    .filter((r) => ("matchNumber" in r ? r.matchNumber + " " + r.robotNumber : r.team).includes(query))
    .sort((a, b) => b.timestamp - a.timestamp);
  return (
    <>
      {props.transferable && <Transfer {...props} />}
      <Card>
        <h2>Report history</h2>
        <input placeholder="Match or team" value={query} onChange={(e) => setQuery(e.target.value)} />
        {reports.map((r) => (
          <Editor key={r.id + r.rev} report={r} {...props} />
        ))}
      </Card>
    </>
  );
}
