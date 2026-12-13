import type { ReactElement } from "react";
import { renderToString as rts } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CommandPalette } from "../components/CommandPalette";
import { RatingChart } from "../components/charts";
import { Shell } from "../components/Shell";
import { demoReports } from "../lib/demo";
import { defaultSettings } from "../lib/settings";
import { summarizeMatches, teamRows } from "../lib/stats";
import type { ReportFeed } from "../lib/useReports";
import { Account } from "./Account";
import { Login, SignUp } from "./Auth";
import { Matches } from "./Matches";
import { Overview } from "./Overview";
import { Pit } from "./Pit";
import { Settings } from "./Settings";
import { Teams } from "./Teams";

// Strip the <!-- --> markers React puts between adjacent text nodes.
const render = (el: ReactElement) => rts(el).replaceAll("<!-- -->", "");

const NOW = 1_750_000_000_000;
const reports = demoReports(NOW);
const live: ReportFeed = { status: "demo", reports, loaded: true, error: null, errorStatus: null, lastSync: NOW };
const empty: ReportFeed = { status: "unconfigured", reports: [], loaded: true, error: null, errorStatus: null, lastSync: null };
const loading: ReportFeed = { ...empty, status: "connecting", loaded: false };
const teams = teamRows(reports);
const leader = teams[0]!.robotNumber;
const none = new Set<string>();

describe("pages render", () => {
  it("overview: tiles, top teams, feed, issues, scouts", () => {
    const html = render(<Overview feed={live} teams={teams} fresh={none} now={NOW} hosted={false} />);
    for (const s of ["Overview", "Reports", "Top teams", "Live feed", "Needs attention", "Scouts", leader]) expect(html).toContain(s);
  });

  it("overview: loading and empty states", () => {
    expect(render(<Overview feed={loading} teams={[]} fresh={none} now={NOW} hosted={false} />)).toContain("Loading reports");
    expect(render(<Overview feed={empty} teams={[]} fresh={none} now={NOW} hosted />)).toContain("No reports yet");
  });

  it("teams: sortable table and team detail", () => {
    const table = render(<Teams feed={live} teams={teams} now={NOW} />);
    expect(table).toContain("Composite");
    expect(table).toContain('aria-sort="ascending"');
    const detail = render(<Teams feed={live} teams={teams} team={leader} now={NOW} />);
    for (const s of [`Team ${leader}`, "Rank 1 of", "Ratings by match", "Match history", "Scout notes"]) expect(detail).toContain(s);
    expect(render(<Teams feed={live} teams={teams} team="00000" now={NOW} />)).toContain("No reports for this team");
  });

  it("matches: list and detail", () => {
    expect(render(<Matches feed={live} fresh={none} now={NOW} />)).toContain("M14");
    expect(render(<Matches feed={live} match="3" fresh={none} now={NOW} />)).toContain("Match 3");
    expect(render(<Matches feed={live} match="999" fresh={none} now={NOW} />)).toContain("No reports for this match");
  });

  it("pit and local settings", () => {
    expect(render(<Pit />)).toContain("Pit scouting");
    expect(render(<Settings settings={defaultSettings()} feed={empty} onSave={() => {}} />)).toContain("enable_cors");
  });

  it("sign-in, sign-up and account pages", () => {
    const props = { server: "https://db.example", onSignedIn: () => {}, onDemo: () => {} };
    expect(render(<Login {...props} />)).toContain("Sign in");
    expect(render(<SignUp {...props} />)).toContain("Create team account");
    const session = { username: "frc9068", password: "pw", teamNumber: "9068", teamName: "Resonance" };
    const html = render(<Account server="https://db.example/" session={session} feed={live} onSessionChange={() => {}} onSignOut={() => {}} />);
    expect(html).toContain("userdb-66726339303638");
    expect(html).toContain("Change team password");
  });

  it("shell, chart and command palette", () => {
    const shell = render(
      <Shell route={{ name: "teams" }} status="live" lastSync={NOW} now={NOW} team="9068" counts={{ teams: 12 }} onSearch={() => {}}>
        <p>body</p>
      </Shell>,
    );
    expect(shell).toContain("FRC 9068 · SCOUTING");
    expect(shell).toContain('aria-current="page"');
    const chart = render(<RatingChart title="t" points={[{ key: "a", label: "M1", auto: 3, teleop: 4 }, { key: "b", label: "M2", auto: null, teleop: 2 }]} />);
    expect(chart).toContain("<svg");
    expect(chart).toContain("Teleop");
    const palette = render(<CommandPalette open onClose={() => {}} teams={teams} matches={summarizeMatches(reports)} />);
    expect(palette).toContain(`Team ${leader}`);
    expect(render(<CommandPalette open={false} onClose={() => {}} teams={teams} matches={[]} />)).toBe("");
  });
});
