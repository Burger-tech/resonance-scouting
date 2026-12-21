import { useState } from "react";
import { demoReports, demoPits, demoAi, demoAiInsights, demoAiMatches } from "./demo";
import { planSchema } from "./events";
import type { ReportFeed } from "./useReports";
import type { Outbox } from "./useOutbox";

export function simulation(now: number): ReportFeed {
  const event = "practice";
  const reports = demoReports(now).map((r) => ({ ...r, event }));
  const roster = [...new Set(reports.map((r) => r.robotNumber))];
  const schedule = Array.from({ length: 24 }, (_, i) => {
    const match = String(i + 1);
    const seen = reports.filter((r) => r.matchNumber === match).map((r) => r.robotNumber);
    const teams = [...new Set([...seen, ...roster.slice((i * 5) % roster.length), ...roster])].slice(0, 6);
    return { match, teams };
  });
  const plan = planSchema.parse({
    type: "event",
    event,
    title: "Practice regional",
    schedule,
    roster,
    shifts: [{ from: 15, to: 24, names: ["Practice scout", "", "", "", "", ""] }],
  });
  return {
    status: "demo",
    scope: "practice",
    event,
    plan,
    plans: [plan],
    reports,
    pits: demoPits(now).map((p) => ({ ...p, event })),
    ai: demoAi(now).map((a) => ({ ...a, event })),
    aiMatches: demoAiMatches(now).map((m) => ({ ...m, event })),
    aiInsights: [demoAiInsights(now, event)],
    gpus: [],
    settings: null,
    usb: null,
    loaded: true,
    error: null,
    errorStatus: null,
    lastSync: now,
  };
}
export function usePractice() {
  const [data, set] = useState<ReportFeed>();
  const outbox: Outbox = {
    pending: [],
    sending: false,
    error: null,
    retry: () => {},
    submit: async (doc) => {
      set(
        (d) =>
          d &&
          (doc.type === "match"
            ? { ...d, reports: [...d.reports, { ...doc, id: doc._id }] }
            : { ...d, pits: [...d.pits, { ...doc, id: doc._id }] }),
      );
      return "saved";
    },
  };
  return { data, outbox, toggle: () => set((d) => (d ? undefined : simulation(Date.now()))), set };
}
