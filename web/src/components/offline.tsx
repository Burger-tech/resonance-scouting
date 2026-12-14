import type { OfflineSupport } from "../lib/offline";
import { docsUrl } from "../lib/router";
import { Card, StatusPill } from "./ui";

const PILL: Record<OfflineSupport, { text: string; color: string }> = {
  ready: { text: "Ready", color: "var(--success)" },
  saving: { text: "Saving…", color: "var(--silver)" },
  insecure: { text: "Not at this address", color: "var(--warning)" },
  unsupported: { text: "Not available", color: "var(--silver)" },
};

/** Where scouting from a browser stands without a connection (see lib/offline.ts). */
export function OfflineCard({ state, hosted }: { state: OfflineSupport; hosted: boolean }) {
  const back = hosted ? "once you're back online" : "once this device reaches the server again, on its Wi-Fi or by USB";
  const port = typeof window === "undefined" ? "" : window.location.port;
  const local = `http://localhost${port ? `:${port}` : ""}`;
  const body: Record<OfflineSupport, string> = {
    ready: `This dashboard opens on this device without a connection. Reports scouted offline are saved in this browser and upload by themselves ${back}.`,
    saving: "Saving the dashboard on this device so it opens without a connection…",
    insecure: `Browsers only keep a site for offline use over https or on localhost, and this server is plain http. On an Android phone or tablet with USB debugging on, plug it into the server computer and open ${local}: from then on it opens offline and uploads over the cable.`,
    unsupported: `This browser can't keep the dashboard for offline use, so it won't open without a connection. Reports scouted while the connection drops still wait in this browser and upload ${back}.`,
  };
  return (
    <Card title="Works offline" subtitle={body[state]} action={<StatusPill text={PILL[state].text} color={PILL[state].color} />}>
      <div className="card-body t-body-sm">
        <a className="text-action" href={`${docsUrl("dashboard")}#scouting-offline`} target="_blank" rel="noreferrer">
          How scouting offline works
        </a>
      </div>
    </Card>
  );
}
