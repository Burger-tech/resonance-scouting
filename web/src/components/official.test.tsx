import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ReportFeed } from "../lib/useReports";
import { OutsideCard, outsideLine, ScoutingAccuracy, TbaNotice } from "./official";

const render = (el: React.ReactElement) => renderToString(el).replaceAll("<!-- -->", "");
const feed = (event: string, status: ReportFeed["status"] = "live") =>
  ({ status, event, reports: [], pits: [], ai: [], aiMatches: [], gpus: [], loaded: true }) as unknown as ReportFeed;

describe("official numbers UI", () => {
  it("explains that demo data has no official scores", () => {
    expect(render(<ScoutingAccuracy feed={feed("2026demo", "demo")} />)).toContain("Needs a real FRC event key");
  });

  it("offers the read key form when self-hosted without one", () => {
    const html = render(<TbaNotice access={{ kind: "none", reason: "no-key" }} state={{ status: "off" }} />);
    expect(html).toContain("The Blue Alliance read key");
    expect(html).toContain("Saved in this browser only");
  });

  it("says Statbotics is unavailable without breaking the team card", () => {
    const html = render(
      <OutsideCard
        team="9068"
        outside={{
          event: "2026cocc",
          access: { kind: "direct", key: "k" },
          epa: { status: "error", message: "Statbotics returned 500." },
          standings: {
            status: "ok",
            data: new Map([["9068", { opr: { opr: 31.46, dpr: 10, ccwm: 21.5 }, rank: { rank: 3, wins: 5, losses: 1, ties: 0, of: 40 } }]]),
          },
        }}
      />,
    );
    expect(html).toContain("Statbotics unavailable");
    expect(html).toContain("31.5");
    expect(html).toContain("of 40 · 5-1-0");
  });

  it("summarises a team for strategy cards", () => {
    const outside = {
      event: "2026cocc",
      access: null,
      epa: { status: "ok" as const, data: new Map([["254", { team: "254", name: null, total: 60.04, auto: null, teleop: null, endgame: null, rank: null }]]) },
      standings: { status: "error" as const, message: "down" },
    };
    expect(outsideLine("254", outside)).toBe("EPA 60.0");
    expect(outsideLine("1", outside)).toBeNull();
  });
});
