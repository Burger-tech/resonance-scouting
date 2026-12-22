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
  return (
    <div className="work work-grid">
      {fields.map((q) => (
        <label key={q.label}>
          {q.label}
          {q.kind === "check" ? (
            <input
              type="checkbox"
              checked={answers[q.label] === "Yes"}
              onChange={(e) => change({ ...answers, [q.label]: e.target.checked ? "Yes" : "No" })}
            />
          ) : (
            <input
              type={q.kind}
              value={Object.hasOwn(answers, q.label) ? answers[q.label] : ""}
              onChange={(e) => change({ ...answers, [q.label]: e.target.value })}
            />
          )}
        </label>
      ))}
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
    <div className="work">
      {value && (
        <>
          <img src={value} className="robot-photo" alt="Robot" />
          <button type="button" disabled={processing} onClick={() => change()}>
            Remove photo
          </button>
        </>
      )}
      <label>
        Robot photo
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
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
