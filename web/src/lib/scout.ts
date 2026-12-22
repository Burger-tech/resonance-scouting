import type {Extra} from "./events";
import { canonicalNumber } from "./couch";
import { NORMAL_STATUS } from "./types";
import type { PitDoc, PitForm } from "./teamdocs";

/**
 * Match reports scouted from the dashboard. The document is the same shape the
 * tablet app writes (MatchData.toJsonString in MatchScoring.kt), plus
 * `type: "match"` and where it came from, so every dashboard and tablet reads
 * it like any other report.
 */

/** Robot status options, identical to the tablet's specialOptions. Defense has its own field. */
export const STATUS_OPTIONS = [NORMAL_STATUS, "Broke Down (Mechanical)", "Lost Connection / Died", "Tipped Over"] as const;
/** What older reports wrote in `special` for defense; read now as `defense: true`. */
export const LEGACY_DEFENSE = "Played Heavy Defense";
const JOIN = " + ";

/** The problems in a report's `special`: none when it's normal. */
export const problemsOf = (special: string) =>
  special
    .split(JOIN)
    .map((p) => p.trim())
    .filter((p) => p && p !== NORMAL_STATUS && p !== "None" && p !== LEGACY_DEFENSE);

/** Several problems in one `special`, which older readers still see as a problem. */
export const joinProblems = (problems: readonly string[]) => (problems.length ? problems.join(JOIN) : NORMAL_STATUS);

export const RATING_HINTS = ["Poor", "Below average", "Average", "Strong", "Elite"] as const;

export interface ScoutForm {
  answers?:Record<string,string>;
  matchNumber: string;
  robotNumber: string;
  auto: number | null;
  teleop: number | null;
  special: string;
  defense: boolean;
  text: string;
  scouterName: string;
}

export interface MatchDoc extends Extra {
  _id: string;
  type: "match";
  source: "web" | "android";
  matchNumber: string;
  scouterName: string;
  scoutingTeam: string;
  robotNumber: string;
  autoPerformance: string;
  pointScoring: string;
  special: string;
  defense?: boolean;
  text: string;
  timestamp: number;
}

export const blankForm = (scouterName = "", matchNumber = ""): ScoutForm => ({
  matchNumber,
  robotNumber: "",
  auto: null,
  teleop: null,
  special: NORMAL_STATUS,
  defense: false,
  text: "",
  scouterName,
});

const answered = (answers?: Record<string, string>) => Object.values(answers ?? {}).some(Boolean);

/** Whether the scout has recorded anything about the robot (a match, team or name alone isn't worth keeping as a draft). */
export const formStarted = (f: ScoutForm): boolean =>
  f.auto != null || f.teleop != null || (!!f.special && f.special !== NORMAL_STATUS) || !!f.defense || !!f.text || answered(f.answers);

/** The same for a pit form. */
export const pitFormStarted = (f: PitForm): boolean =>
  !!(f.drivetrain || f.weightLb || f.autoStarts?.length || f.autoRoutines || f.scoring || f.endgame || f.notes || f.photo) || answered(f.answers);

export type FormErrors = Partial<Record<keyof ScoutForm, string>>;

const MAX_TEAM = 99999;

/** Problems that block saving, keyed by field. Empty when the form is ready. */
export function validate(form: ScoutForm): FormErrors {
  const errors: FormErrors = {};
  const match = form.matchNumber.trim();
  if (!match) errors.matchNumber = "Enter the match number.";
  else if (match.length > 12) errors.matchNumber = "That match number is too long.";
  const team = form.robotNumber.trim();
  if (!team) errors.robotNumber = "Enter the team you watched.";
  else if (!/^\d+$/.test(team) || Number(team) < 1 || Number(team) > MAX_TEAM) errors.robotNumber = "Team numbers are digits only.";
  if (form.auto === null) errors.auto = "Rate autonomous.";
  if (form.teleop === null) errors.teleop = "Rate teleop scoring.";
  if (!form.scouterName.trim()) errors.scouterName = "Add your name so the team knows who scouted.";
  return errors;
}

/** A typed match as reports store it: "007" → "7", and playoff ids in lower case ("SF1M1" → "sf1m1") as schedules have them. */
export const matchId = (typed: string): string => {
  const t = typed.trim();
  return /^(ef|qf|sf|f)\d+m\d+$/i.test(t) ? t.toLowerCase() : canonicalNumber(t);
};

const slug = (s: string) => s.trim().replace(/[^A-Za-z0-9]+/g, "_").slice(0, 24) || "x";

const randomSuffix = () => {
  const bytes = new Uint8Array(3);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
};

/**
 * Document id: readable, URL-safe and unique per save, e.g.
 * `m-12-9068-1750000000000-a1b2c3`. The tablet app uses the same scheme.
 */
export const reportId = (matchNumber: string, robotNumber: string, timestamp: number, suffix = randomSuffix()) =>
  `m-${slug(matchNumber)}-${slug(robotNumber)}-${timestamp}-${suffix}`;

export function buildDoc(form: ScoutForm, scoutingTeam: string, timestamp: number, suffix?: string): MatchDoc {
  const matchNumber = matchId(form.matchNumber);
  const robotNumber = canonicalNumber(form.robotNumber.trim());
  return {
    _id: reportId(matchNumber, robotNumber, timestamp, suffix),
    type: "match",
    source: "web",
    matchNumber,
    scouterName: form.scouterName.trim(),
    scoutingTeam: scoutingTeam.trim() || "Unknown",
    robotNumber,
    autoPerformance: String(form.auto ?? ""),
    pointScoring: String(form.teleop ?? ""),
    special: form.special || NORMAL_STATUS,
    ...(form.defense && { defense: true }),
    text: form.text.trim(),
    timestamp,
  };
}

/** The match after this one, when the match number is a plain number. */
export function nextMatch(matchNumber: string): string {
  const m = matchNumber.trim();
  return /^\d+$/.test(m) ? String(Number(m) + 1) : m;
}

// ---------- Outbox ----------

/**
 * Reports wait here until the database confirms them, so nothing is lost to
 * flaky event Wi-Fi or a closed tab. Each entry remembers which database it
 * belongs to; switching teams or servers never sends a report to the wrong one.
 */
export interface OutboxEntry {
  target: string;
  doc: OutboxDoc;
}

/** Anything the dashboard writes through the outbox: match and pit reports. */
export type OutboxDoc = MatchDoc | PitDoc;

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const OUTBOX_KEY = "resonance.outbox";

export function loadOutbox(store: KeyValueStore, strict = false): OutboxEntry[] {
  try {
    const parsed = JSON.parse(store.getItem(OUTBOX_KEY) ?? "[]") as unknown;
    const entries = Array.isArray(parsed)
      ? parsed.filter((e): e is OutboxEntry => !!e && typeof e.target === "string" && !!e.doc && typeof e.doc._id === "string")
      : [];
    if (strict && (!Array.isArray(parsed) || entries.length !== parsed.length)) throw Error();
    return entries;
  } catch {
    if (strict) throw Error("Cannot read the upload queue. Check browser storage before saving again.");
    return [];
  }
}

export function saveOutbox(store: KeyValueStore, entries: OutboxEntry[]): void {
  try {
    store.setItem(OUTBOX_KEY, JSON.stringify(entries));
  } catch {
    throw new Error("Browser storage is full or blocked. Free space and try saving again.");
  }
}

/** Thrown by a writer when the database already has the document (an earlier upload got through). */
export const isAlreadySaved = (err: unknown) => (err as { status?: number })?.status === 409;

/** The database refused this one document (malformed, too large), not the connection or the login. */
const refusedOnlyThis = (err: unknown) => [400, 413, 415].includes((err as { status?: number })?.status ?? 0);

/**
 * Sends the entries for `target`, oldest first, stopping at the first failure
 * (the rest would most likely fail the same way), except when the database
 * refused just that report: then the rest still go. Entries for other targets
 * are kept untouched.
 */
export async function flushOutbox(
  entries: OutboxEntry[],
  target: string,
  put: (doc: OutboxDoc) => Promise<void>,
): Promise<{ sent: OutboxDoc[]; left: OutboxEntry[]; error: unknown }> {
  const sent: OutboxDoc[] = [];
  const left: OutboxEntry[] = [];
  let error: unknown = null;
  let stopped = false;
  for (const entry of entries) {
    if (entry.target !== target || stopped) {
      left.push(entry);
      continue;
    }
    try {
      await put(entry.doc);
      sent.push(entry.doc);
    } catch (err) {
      if (isAlreadySaved(err)) {
        sent.push(entry.doc);
      } else {
        error ??= err;
        stopped = !refusedOnlyThis(err);
        left.push(entry);
      }
    }
  }
  return { sent, left, error };
}
