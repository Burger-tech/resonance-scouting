import { useCallback, useEffect, useState, type SetStateAction } from "react";
import type { ReportFeed } from "../lib/useReports";

/**
 * A form kept in this browser until it's saved. `started` says whether the
 * scout has recorded anything yet: a form that isn't started is neither kept
 * nor restored, so opening one again gets a fresh suggestion or prefill
 * instead of the blank form left by an earlier visit.
 */
export function useDraft<T>(feed: ReportFeed, key: string, initial: () => T, started: (form: T) => boolean) {
  const id = "draft:" + JSON.stringify([feed.scope, feed.event, key]);
  const persist = !!feed.scope && feed.status !== "demo";
  const [form, setForm] = useState<T>(() => {
    try {
      const kept = persist ? (JSON.parse(localStorage.getItem(id) ?? "null") as T | null) : null;
      if (kept && started(kept)) return kept;
    } catch {
      /* Storage unavailable */
    }
    return initial();
  });
  const [error, setError] = useState("");
  useEffect(() => {
    if (!persist) return;
    try {
      if (started(form)) localStorage.setItem(id, JSON.stringify(form));
      else localStorage.removeItem(id);
      setError("");
    } catch {
      setError("Draft could not be saved on this device.");
    }
    // `started` is a constant function; a new form is what needs saving.
  }, [form, persist, id]);
  // Keep one in-memory undo point only until the next edit or successful save.
  const [previous, setPrevious] = useState<{ form: T }>();
  const set = useCallback((next: SetStateAction<T>) => {
    setPrevious(undefined);
    setForm(next);
  }, []);
  const replace = (next: T) => {
    setPrevious({ form });
    setForm(next);
  };
  const undo = previous && (() => set(previous.form));
  return [form, set, error, replace, undo] as const;
}

export function Questions({
  feed,
  form,
  answers = {},
  change,
}: {
  feed: ReportFeed;
  form: "match" | "pit";
  answers?: Record<string, string>;
  change: (answers: Record<string, string>) => void;
}) {
  const fields = feed.plan?.fields.filter((q) => q.form === form);
  if (!fields?.length) return null;
  const set = (label: string, value: string) => change({ ...answers, [label]: value });
  return (
    <div className="questions">
      {fields.map((q) => {
        const value = Object.hasOwn(answers, q.label) ? (answers[q.label] ?? "") : "";
        if (q.kind === "counter") {
          const n = Number(value) || 0;
          return (
            <div key={q.label} className="question" role="group" aria-label={q.label}>
              <span className="scout-label">{q.label}</span>
              <div className="counter">
                <button type="button" aria-label={`${q.label}: one less`} disabled={n <= 0} onClick={() => set(q.label, String(Math.max(0, n - 1)))}>
                  −
                </button>
                <output aria-live="polite">{value === "" ? 0 : n}</output>
                <button type="button" aria-label={`${q.label}: one more`} onClick={() => set(q.label, String(n + 1))}>
                  +
                </button>
              </div>
            </div>
          );
        }
        if (q.kind === "choice" || q.kind === "rating") {
          const options = q.kind === "rating" ? ["1", "2", "3", "4", "5"] : (q.options ?? []);
          return (
            <div key={q.label} className="question" role="radiogroup" aria-label={q.label}>
              <span className="scout-label">{q.label}</span>
              <div className={`question-options ${q.kind}`}>
                {options.map((o) => (
                  <button key={o} type="button" role="radio" aria-checked={value === o} onClick={() => set(q.label, value === o ? "" : o)}>
                    {o}
                  </button>
                ))}
              </div>
            </div>
          );
        }
        return (
          <div key={q.label} className="question work">
            <label>
              {q.kind === "check" ? (
                <>
                  <input type="checkbox" checked={value === "Yes"} onChange={(e) => set(q.label, e.target.checked ? "Yes" : "No")} />
                  {q.label}
                </>
              ) : (
                <>
                  <span className="scout-label">{q.label}</span>
                  <input type={q.kind} inputMode={q.kind === "number" ? "decimal" : undefined} value={value} onChange={(e) => set(q.label, e.target.value)} />
                </>
              )}
            </label>
          </div>
        );
      })}
    </div>
  );
}

export function Photo({
  value,
  change,
  processing,
  setProcessing,
}: {
  value?: string;
  change: (s?: string) => void;
  processing: boolean;
  setProcessing: (busy: boolean) => void;
}) {
  const [error, setError] = useState("");
  return (
    <div className="photo">
      {value && <img src={value} className="robot-photo" alt="Robot" />}
      <label className="btn btn-secondary">
        {value ? "Change photo" : "Add a robot photo"}
        <input
          type="file"
          disabled={processing}
          accept="image/*"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            e.target.value = "";
            setProcessing(true);
            setError("");
            try {
              const bitmap = await createImageBitmap(file);
              const scale = Math.min(1, 640 / Math.max(bitmap.width, bitmap.height));
              const canvas = document.createElement("canvas");
              canvas.width = bitmap.width * scale;
              canvas.height = bitmap.height * scale;
              canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
              bitmap.close();
              const data = canvas.toDataURL("image/jpeg", 0.65);
              if (data.length > 220000) throw Error();
              change(data);
            } catch {
              setError("Could not load this image. Try a smaller JPEG.");
            } finally {
              setProcessing(false);
            }
          }}
        />
      </label>
      {value && (
        <button type="button" className="text-action" disabled={processing} onClick={() => change()}>
          Remove photo
        </button>
      )}
      {error && (
        <p role="alert" className="c-warning">
          {error}
        </p>
      )}
    </div>
  );
}
