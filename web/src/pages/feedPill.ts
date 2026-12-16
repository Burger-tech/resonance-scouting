import type { FeedStatus } from "../lib/useReports";

export function feedPill(status: FeedStatus): { text: string; color: string } {
  switch (status) {
    case "live":
      return { text: "Live sync", color: "var(--success)" };
    case "demo":
      return { text: "Demo data", color: "var(--warning)" };
    case "connecting":
      return { text: "Connecting", color: "var(--warning)" };
    case "reconnecting":
      return { text: "Reconnecting", color: "var(--warning)" };
    case "unconfigured":
      return { text: "Not connected", color: "var(--warning)" };
    case "error":
      return { text: "Offline", color: "var(--red)" };
  }
}
