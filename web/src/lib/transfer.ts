import { z } from "zod";
import { PHOTO_LIMIT } from "./photo";
import type { OutboxDoc } from "./scout";
import { eventKey } from "./events";

const team = z.string().regex(/^[1-9]\d{0,4}$/);
const rating = z.string().regex(/^[1-5]$/);
const shared = {
  source: z.enum(["web", "android"]),
  timestamp: z.number().int().positive(),
  event: eventKey.optional(),
  scoutingTeam: z.string(),
  scouterName: z.string(),
  answers: z.record(z.string(), z.string()).optional(),
};
const schema = z.discriminatedUnion("type", [
  z.object({
    ...shared,
    type: z.literal("match"),
    _id: z.string().regex(/^m-[\w-]+$/),
    robotNumber: team,
    matchNumber: z.string().min(1).max(12),
    autoPerformance: rating,
    pointScoring: rating,
    special: z.string(),
    defense: z.boolean().optional(),
    text: z.string(),
  }),
  z.object({
    ...shared,
    type: z.literal("pit"),
    _id: z.string().regex(/^p-[\w-]+$/),
    team,
    drivetrain: z.string(),
    weightLb: z.number().nullable(),
    autoStarts: z.array(z.string()),
    autoRoutines: z.string(),
    scoring: z.string(),
    endgame: z.string(),
    notes: z.string(),
    photo: z
      .string()
      .max(PHOTO_LIMIT)
      .regex(/^data:image\/jpeg;base64,[a-zA-Z0-9+/=]+$/)
      .optional(),
  }),
]);
export function decodeReport(value: string, event: string, teamNumber: string): OutboxDoc {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw Error("Invalid Resonance report.");
  }
  const doc = schema.safeParse(parsed).data;
  if (!doc) throw Error("Invalid Resonance report.");
  if ((doc.event ?? "") !== event) throw Error("Report belongs to a different event.");
  if (teamNumber && /^\d+$/.test(doc.scoutingTeam) && doc.scoutingTeam !== teamNumber) throw Error("Report belongs to another scouting team.");
  return doc;
}
export function frames(doc: OutboxDoc) {
  const bytes = new TextEncoder().encode(JSON.stringify(doc));
  const count = Math.ceil(bytes.length / 720);
  return Array.from({ length: count }, (_, i) =>
    ["RS1", doc._id, i, count, btoa(String.fromCharCode(...bytes.slice(i * 720, (i + 1) * 720)))].join(":"),
  );
}
export class Assembly {
  private parts = new Map<number, string>();
  private key = "";
  add(input: string) {
    const [prefix, id, n, total, data, extra] = input.split(":");
    if (
      prefix !== "RS1" ||
      extra !== undefined ||
      !id ||
      !n ||
      !total ||
      !data ||
      !Number.isInteger(+n) ||
      !Number.isInteger(+total) ||
      +total > 512 ||
      +n < 0 ||
      +n >= +total ||
      data.length > 1000
    )
      throw Error("Choose a Resonance QR code.");
    const key = id + ":" + total;
    if (this.key && this.key !== key) throw Error("Different report. Finish this set or reset the scanner first.");
    const part = atob(data);
    this.key = key;
    this.parts.set(+n, part);
    if (this.parts.size !== +total) return { progress: this.parts.size + " / " + total };
    const bytes = Array.from({ length: +total }, (_, i) => this.parts.get(i)!).join("");
    this.parts.clear();
    this.key = "";
    const value = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bytes, (c) => c.charCodeAt(0)));
    if (JSON.parse(value)?._id !== id) throw Error("Report ID does not match the code.");
    return { value };
  }
}

/**
 * A camera that keeps reading: codes from several reports, in any order and repeated.
 * Each report gets its own Assembly; finished, imported and rejected reports are remembered so a
 * sender that loops doesn't list them again.
 */
export class LiveAssembly {
  private parts = new Map<string, Assembly>();
  private seen = new Set<string>();
  private event: string;
  private team: string;
  constructor(event: string, team: string) {
    this.event = event;
    this.team = team;
  }
  /** Lets these reports be read again, as after discarding them. */
  forget(ids: Iterable<string>) {
    for (const id of ids) this.seen.delete(id);
  }
  /** A new report, a reason it was rejected, progress, or nothing new. */
  add(input: string): { doc: OutboxDoc } | { rejected: { id: string; reason: string } } | { progress: string } | null {
    const id = input.split(":")[1] ?? "";
    if (this.seen.has(id)) return null;
    const assembly = this.parts.get(id) ?? new Assembly();
    this.parts.set(id, assembly);
    let result: ReturnType<Assembly["add"]>;
    try {
      result = assembly.add(input);
    } catch (e) {
      this.parts.delete(id);
      return id ? { rejected: { id, reason: (e as Error).message } } : null;
    }
    if (!result.value) return { progress: result.progress ?? "" };
    this.parts.delete(id);
    this.seen.add(id);
    try {
      return { doc: decodeReport(result.value, this.event, this.team) };
    } catch (e) {
      return { rejected: { id, reason: (e as Error).message } };
    }
  }
}

/** The tablet login as the text of a setup code; the tablet's Scan setup code reads the same format. */
export const tabletSetupCode = (username: string, password: string) => `RSTAB1:${username}:${password}`;
