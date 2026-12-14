import { docsUrl } from "../lib/router";
import { formatReportTime, pluralize } from "../lib/stats";
import { usbRunning, usbTabletState, type Tone } from "../lib/teamdocs";
import type { UsbSync, UsbTablet } from "../lib/types";
import { Card, Divider, StatusPill } from "./ui";

const TONE: Record<Tone, string> = {
  success: "var(--success)",
  warning: "var(--warning)",
  muted: "var(--silver)",
  error: "var(--red)",
};

export const USB_DOCS = `${docsUrl("self-hosting")}#getting-reports-off-the-tablets`;

function detail(t: UsbTablet, now: number): string {
  if (!t.connected) {
    const seen = `Last plugged in ${formatReportTime(t.lastSeen, now)}`;
    return t.reports ? `${seen} · ${pluralize(t.reports, "report")} on it` : seen;
  }
  if (t.state === "ready") {
    const parts = [`${pluralize(t.reports, "report")} on the tablet`, `${t.added} new`];
    if (t.lastPull) parts.push(`checked ${formatReportTime(t.lastPull, now)}`);
    if (t.tunnel) parts.push("the app syncs over the cable");
    return parts.join(" · ");
  }
  return t.message;
}

/**
 * Self-hosted servers: tablets plugged into the server computer by USB, which
 * is how reports get off them at events without Wi-Fi (selfhost/usb).
 */
export function UsbSyncCard({ usb, now }: { usb: UsbSync | null; now: number }) {
  const live = usbRunning(usb, now) ? usb : null;
  const pill = live
    ? live.adbError
      ? { text: "adb problem", color: TONE.error }
      : { text: "Running", color: TONE.success }
    : usb
      ? { text: "Stopped", color: TONE.warning }
      : { text: "Not running", color: TONE.muted };

  return (
    <Card
      title="Tablets over USB"
      subtitle="How reports get off the tablets at events without Wi-Fi: plug a tablet into this server's computer and its reports copy into the database within seconds. It gets the team's reports back too."
      action={<StatusPill text={pill.text} color={pill.color} />}
    >
      {live ? (
        <>
          {live.adbError && <div className="card-body t-body-sm c-warning">adb: {live.adbError}</div>}
          {live.tablets.length ? (
            live.tablets.map((t) => {
              const state = usbTabletState(t);
              return (
                <div className="list-row" key={t.key}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="t-label-lg">{t.model}</div>
                    <div className="t-body-sm c-muted">{detail(t, now)}</div>
                  </div>
                  <StatusPill text={state.text} color={TONE[state.tone]} />
                </div>
              );
            })
          ) : (
            <div className="card-body t-body-sm c-muted">No tablets plugged in yet. Plug one in and it shows up here.</div>
          )}
        </>
      ) : (
        <div className="card-body t-body-sm c-muted">
          {usb ? `The USB sync stopped reporting ${formatReportTime(usb.updatedAt, now)}. ` : "The USB sync isn't running on this server. "}
          On Linux it's part of the install: re-run the installer (add <code>USB_SYNC=on</code> if it was turned off). On a Mac or Windows
          computer, install adb, then run <code>python3 usb/resonance_usb.py</code> from the install folder.
        </div>
      )}
      <Divider />
      <div className="card-body t-body-sm">
        <div className="t-label c-muted">On each tablet, once</div>
        <ol style={{ margin: "6px 0 10px", paddingLeft: 20, display: "grid", gap: 4 }}>
          <li>
            In the tablet's Settings, open About tablet (on Samsung, then Software information) and tap <b>Build number</b> 7 times.
          </li>
          <li>
            Open <b>Developer options</b> and turn on <b>USB debugging</b>.
          </li>
          <li>
            Plug it into this server's computer with a data cable, then tap <b>Allow</b> on the tablet (tick Always allow).
          </li>
        </ol>
        {live?.dashboardPort && (
          <p style={{ margin: "0 0 10px" }}>
            Scouting in a browser instead? Phones and tablets plugged in here can open <b>http://localhost:{live.dashboardPort}</b>: the dashboard
            then works offline on that device and uploads over the cable.
          </p>
        )}
        <a className="text-action" href={USB_DOCS} target="_blank" rel="noreferrer">
          USB sync in the docs
        </a>
      </div>
    </Card>
  );
}
