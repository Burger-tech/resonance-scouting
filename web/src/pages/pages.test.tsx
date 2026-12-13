import { renderToString as rts } from "react-dom/server";
import type { ReactElement } from "react";

// Strip the <!-- --> markers React puts between adjacent text nodes.
const renderToString = (el: ReactElement) => rts(el).replaceAll("<!-- -->", "");
import { describe, expect, it } from "vitest";
import { demoReports } from "../lib/demo";
import { defaultSettings } from "../lib/settings";
import { processRobotStats } from "../lib/stats";
import type { ReportFeed } from "../lib/useReports";
import { Matches } from "./Matches";
import { Overview } from "./Overview";
import { Pit } from "./Pit";
import { Settings } from "./Settings";
import { Teams } from "./Teams";
import { Account } from "./Account";
import { Login, SignUp } from "./Auth";

const reports = demoReports(1_750_000_000_000);
const live: ReportFeed = { status: "demo", reports, loaded: true, error: null, errorStatus: null, lastSync: 1_750_000_000_000 };
const empty: ReportFeed = { status: "unconfigured", reports: [], loaded: true, error: null, errorStatus: null, lastSync: null };
const leader = processRobotStats(reports)[0]!.robotNumber;

describe("pages render", () => {
  it("overview shows the leader and recent captures", () => {
    const html = renderToString(<Overview feed={live} conn={null} />);
    expect(html).toContain("Overview");
    expect(html).toContain("Recent captures");
    expect(html).toContain(leader);
  });

  it("team board and team detail", () => {
    expect(renderToString(<Teams feed={live} />)).toContain("Team board");
    const detail = renderToString(<Teams feed={live} team={leader} />);
    expect(detail).toContain(`Team ${leader}`);
    expect(detail).toContain("Match history");
    expect(renderToString(<Teams feed={live} team="00000" />)).toContain("No reports for this team");
  });

  it("matches list and detail", () => {
    expect(renderToString(<Matches feed={live} />)).toContain("M14");
    expect(renderToString(<Matches feed={live} match="3" />)).toContain("Match 3");
  });

  it("empty states, pit and settings", () => {
    expect(renderToString(<Overview feed={empty} conn={{ url: "http://x", db: "scouting" }} />)).toContain("No reports in the database yet");
    expect(renderToString(<Teams feed={empty} />)).toContain("No match reports yet");
    expect(renderToString(<Pit />)).toContain("Pit scouting");
    expect(renderToString(<Settings settings={defaultSettings()} feed={empty} onSave={() => {}} />)).toContain("enable_cors");
  });

  it("sign-in, sign-up and account pages", () => {
    const props = { server: "https://db.example", onSignedIn: () => {}, onDemo: () => {} };
    expect(renderToString(<Login {...props} />)).toContain("Sign in");
    expect(renderToString(<SignUp {...props} />)).toContain("Create team account");
    const session = { username: "frc9068", password: "pw", teamNumber: "9068", teamName: "Resonance" };
    const html = renderToString(
      <Account server="https://db.example/" session={session} feed={live} onSessionChange={() => {}} onSignOut={() => {}} />,
    );
    expect(html).toContain("userdb-66726339303638");
    expect(html).toContain("https://db.example");
    expect(html).toContain("Change team password");
  });
});
