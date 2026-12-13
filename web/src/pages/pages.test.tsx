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
import { AuthClient, Session, type Me } from "../lib/session";
import { AuthCallback, Login, SignUp } from "./Auth";
import { Matches } from "./Matches";
import { Onboarding } from "./Onboarding";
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

  it("sign-in, sign-up and OAuth return", () => {
    const client = new AuthClient("https://auth.example/");
    const props = { client, onSignedIn: () => {}, onDemo: () => {} };
    const login = render(<Login {...props} notice="Your session ended. Sign in again." />);
    for (const s of ["Sign in", "Email", "Your session ended", "Create an account"]) expect(login).toContain(s);
    expect(render(<SignUp {...props} />)).toContain("Next you&#x27;ll set up your team");
    expect(render(<AuthCallback client={client} error="Sign-in was cancelled." onSignedIn={() => {}} />)).toContain("Sign-in was cancelled.");
    expect(render(<AuthCallback client={client} code="abc" onSignedIn={() => {}} />)).toContain("Signing you in");
  });

  it("onboarding: find a team, or wait for approval", () => {
    const session = new Session(new AuthClient("https://auth.example"), "rt", { onMe() {}, onExpired() {} });
    const me: Me = { user: { id: "u_1", name: "Ada Lovelace", email: "ada@example.com", logins: ["google"] }, team: null, request: null };
    const choose = render(<Onboarding session={session} me={me} onSignOut={() => {}} />);
    for (const s of ["Welcome, Ada", "FRC team number", "Signed in as ada@example.com"]) expect(choose).toContain(s);
    const waiting = render(
      <Onboarding session={session} me={{ ...me, request: { team: 9068, name: "Resonance", at: new Date(NOW).toISOString() } }} onSignOut={() => {}} />,
    );
    for (const s of ["Waiting for approval", "FRC 9068 · Resonance", "Cancel request"]) expect(waiting).toContain(s);
  });

  it("hosted settings: team, members, tablets, profile", () => {
    const session = new Session(new AuthClient("https://auth.example"), "rt", { onMe() {}, onExpired() {} });
    const team = { number: 9068, name: "Resonance", role: "admin" as const, db: "team-9068" };
    const me = { user: { id: "u_1", name: "Ada", email: "ada@example.com", logins: ["email" as const] }, team, request: null };
    const html = render(<Account session={session} me={me} feed={live} couchUrl="https://db.example/" onSignOut={() => {}} />);
    for (const s of ["FRC 9068", "Rename team", "Members", "Tablets", "team-9068-sync", "https://db.example", "Change password"]) {
      expect(html).toContain(s);
    }
    const member = render(<Account session={session} me={{ ...me, team: { ...team, role: "member" } }} feed={live} couchUrl="https://db.example" onSignOut={() => {}} />);
    expect(member).not.toContain("Rename team");
    expect(member).not.toContain("team-9068-sync");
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
