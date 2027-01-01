import type { ComponentProps, ReactElement } from "react";
import { renderToString as rts } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CommandPalette } from "../components/CommandPalette";
import { OfflineCard } from "../components/offline";
import { AuthShell, Shell } from "../components/Shell";
import { demoAi, demoAiInsights, demoAiMatches, demoGpus, demoPits, demoPlan, demoReports } from "../lib/demo";
import { planSchema, readPlan } from "../lib/events";
import { eventGames, nextGame } from "../lib/games";
import { defaultSettings } from "../lib/settings";
import { summarizeMatches, teamRows } from "../lib/stats";
import { scopeFeed } from "../lib/events";
import { toTeamSettings, blankPitForm, buildPitDoc, matchName, toGpuStatus } from "../lib/teamdocs";
import type { ReportFeed } from "../lib/useReports";
import { Account } from "./Account";
import { InsightsSettings } from "./InsightsSettings";
import { AuthClient, Session, type Me } from "../lib/session";
import { AuthCallback, ForgotPassword, Login, ResetPassword, SignUp } from "./Auth";
import { AlertsCard } from "../components/alerts";
import { Matches } from "./Matches";
import { Onboarding } from "./Onboarding";
import { Overview } from "./Overview";
import { Gpu } from "./Gpu";
import { Pit } from "./Pit";
import { Scout } from "./Scout";
import type { Outbox } from "../lib/useOutbox";
import { Settings } from "./Settings";
import { SettingsLayout } from "../components/SettingsLayout";
import { settingsGroups, settingsPage, type SettingsContext } from "../lib/settingsPages";
import type { SettingsPage } from "../lib/router";
import { needsSetup, Setup, setupSteps } from "./Setup";
import { InvitePage } from "./Invite";
import { Teams } from "./Teams";
import { Strategy } from "./Strategy";
import { simulation } from "../lib/practice";

// Strip the <!-- --> markers React puts between adjacent text nodes.
const render = (el: ReactElement) => rts(el).replaceAll("<!-- -->", "");

/** Every page of Settings this person sees, one after another. */
const allSettings = (ctx: SettingsContext, page: (p: SettingsPage) => ReactElement) =>
  settingsGroups(ctx)
    .flatMap((g) => g.links)
    .filter((l) => l.page !== "ai-insights")
    .map((l) => render(page(l.page)))
    .join("");
const localSettings = (props: Omit<ComponentProps<typeof Settings>, "page" | "offline">) =>
  allSettings({ hosted: false, admin: false, connected: props.settings.source !== "demo" && props.settings.url !== "" }, (p) => <Settings {...props} page={p} offline="ready" />);
const hostedSettings = (props: Omit<ComponentProps<typeof Account>, "page" | "offline">) =>
  allSettings({ hosted: true, admin: props.me.team.role === "admin", connected: true }, (p) => <Account {...props} page={p} offline="ready" />);

const NOW = 1_750_000_000_000;
const reports = demoReports(NOW);
const live: ReportFeed = {
  status: "demo",
  reports,
  pits: demoPits(NOW),
  ai: demoAi(NOW),
  aiMatches: demoAiMatches(NOW),
  aiInsights: [demoAiInsights(NOW)],
  gpus: demoGpus(NOW),
  settings: null,
  usb: null,
  loaded: true,
  error: null,
  errorStatus: null,
  lastSync: NOW,
};
const empty: ReportFeed = { status: "unconfigured", reports: [], pits: [], ai: [], aiMatches: [], aiInsights: [], gpus: [], settings: null, usb: null, loaded: true, error: null, errorStatus: null, lastSync: null };
const loading: ReportFeed = { ...empty, status: "connecting", loaded: false };
const teams = teamRows(reports);
const leader = teams[0]!.robotNumber;
const none = new Set<string>();

describe("pages render", () => {
  const overview = (props: Partial<ComponentProps<typeof Overview>> = {}) => render(<Overview feed={live} teams={teams} fresh={none} now={NOW} hosted={false} {...props} />);
  const planned = { ...live, plan: demoPlan(NOW) };

  it("overview: progress, top teams, reports, problems, scouts", () => {
    const html = overview();
    for (const s of ["Robot problems", "Latest reports", "Top teams", "Scouts", "To do", "Best at the event", "Suggested partners", "Auto and teleop", leader, "Connect database"]) expect(html).toContain(s);
    // No schedule: reports are counted instead of robots, and there's no match to show.
    expect(html).toContain("Match reports");
    for (const s of ["Matches played", "Your next match", "9068's matches"]) expect(html).not.toContain(s);
    expect(overview({ feed: { ...live, status: "live" } })).not.toContain("Connect database");
  });

  it("overview: the next match, who's in it, and the team's own numbers", () => {
    const html = overview({ feed: planned, team: "9068" });
    const next = nextGame(eventGames(planned, null), "9068")!;
    for (const s of ["Your next match", `Q${next.match}</a>`, "Red alliance", "Blue alliance", "(yours)", "Plan this match", "9068&#x27;s matches", "still to play", "Matches played", "of 48", "Robots scouted"]) expect(html).toContain(s);
    for (const t of next.teams) expect(html).toMatch(new RegExp(`class="bumper (red|blue) ${t === "9068" ? "own" : ""}" href="#/teams/${t}"`));
    // A team that isn't here: the event's next match, and nothing about its own.
    const visitor = overview({ feed: planned, team: "254" });
    expect(visitor).toContain(">Next match<");
    expect(visitor).not.toContain("(yours)");
    expect(visitor).not.toContain("254&#x27;s matches");
  });

  it("overview: the last match once every match is done", () => {
    const plan = demoPlan(NOW);
    const over = { ...planned, plan: { ...plan, schedule: plan.schedule.slice(0, 14) } };
    const html = overview({ feed: over, team: "9068" });
    for (const s of ["Your last match", "See the match", "Every match is done", "not visited"]) expect(html).toContain(s);
    expect(html).not.toContain("Plan this match");
  });

  it("overview: loading and empty states", () => {
    expect(render(<Overview feed={loading} teams={[]} fresh={none} now={NOW} hosted={false} />)).toContain("Loading reports");
    const newTeam = render(<Overview feed={empty} teams={[]} fresh={none} now={NOW} hosted />);
    // The tablet login and server address have a page of their own.
    for (const s of ["No reports yet", 'href="#/settings/tablets"']) expect(newTeam).toContain(s);
    expect(render(<Overview feed={empty} teams={[]} fresh={none} now={NOW} hosted={false} />)).toContain('href="#/settings"');
  });

  it("overview: Parallax and pit progress, and the AI-only event", () => {
    const html = overview();
    for (const s of ["Analysed by Parallax", "Working on Q15, 43%", "Pits visited", '<b>8</b><span>of 16</span>', 'href="#/pit"']) expect(html).toContain(s);
    // People-only with nothing from Parallax or the pits: neither is brought up.
    const people = overview({ feed: { ...live, gpus: [], pits: [] }, mode: "people" });
    for (const s of ["Pits visited", "Analysed by Parallax"]) expect(people).not.toContain(s);
    const aiOnly = overview({ feed: { ...planned, reports: [] }, teams: [], mode: "ai", team: "9068" });
    for (const s of ["Your next match", "from Parallax&#x27;s cycles", "Teleop cycles per match", "Quickest cycle", "Scout pits"]) expect(aiOnly).toContain(s);
    for (const s of ["No reports yet", "Latest reports", "Robots scouted", "Auto rating"]) expect(aiOnly).not.toContain(s);
    // Nothing analysed yet: the page still says what's next and what to do.
    const waiting = overview({ feed: { ...planned, status: "live", event: "2026demo", reports: [], ai: [], aiMatches: [], aiInsights: [], gpus: [] }, teams: [], mode: "ai", team: "9068" });
    for (const s of ["Connect a GPU for Parallax", "No GPU machine connected", "No numbers yet"]) expect(waiting).toContain(s);
    expect(waiting).not.toContain("Top teams");
  });

  it("teams: sortable table and team detail", () => {
    const table = render(<Teams feed={live} teams={teams} now={NOW} />);
    // Ranked overall by default (scouting alone until EPA and OPR load), with the switch and the columns.
    for (const s of ["Rank by", "Scouting only", "Overall", "EPA", "OPR", "ranked overall"]) expect(table).toContain(s);
    expect(table).toContain("Composite");
    expect(table).toContain('aria-sort="ascending"');
    const detail = render(<Teams feed={live} teams={teams} team={leader} now={NOW} />);
    for (const s of [`Team </span>${leader}</h1>`, `<b>1st</b> of ${teams.length} overall`, "Compared with the other teams", "Match by match", "What the scout saw", "Problems"]) expect(detail).toContain(s);
    // Newest match first, by the name everyone calls it.
    const row = teams.find((t) => t.robotNumber === leader)!;
    expect(detail.match(/href="#\/matches\/[^"]+">([^<]+)</)![1]).toBe(matchName(row.lastMatch));
    // One line per team on each strip, this team's picked out once.
    const strip = detail.split('<li class="strip-row">')[1]!;
    expect(strip.split("<i ")).toHaveLength(teams.length + 1);
    expect(strip.split('class="own"')).toHaveLength(2);
    expect(render(<Teams feed={live} teams={teams} team="00000" now={NOW} />)).toContain("No reports for this team");
    expect(detail).toContain("The robot");
    expect(detail).toContain("AI match stats");
    // Seen in the pits or by Parallax, but not by a scout yet.
    expect(render(<Teams feed={{ ...live, reports: [] }} teams={teams.filter((t) => t.robotNumber !== leader)} team={leader} now={NOW} />)).toContain("No match reports from scouts yet");
  });

  it("shows AI rank beside Overall on both boards and credits the analysis on team pages", () => {
    const data = live.aiInsights[0]!;
    const entry = data.rankings[0]!;
    for (const mode of ["people", "ai"] as const) {
      const table = render(<Teams feed={live} teams={teams} now={NOW} mode={mode} />);
      expect(table).toContain("AI rank");
      expect(table).toContain(`title="${entry.reason}">${entry.rank}</td>`);
      const detail = render(<Teams feed={live} teams={mode === "ai" ? [] : teams} team={entry.team} now={NOW} mode={mode} />);
      for (const text of ["AI analysis", "AI rank #1", "Baseline rank #2", entry.reason, data.model, "Generated", "AI-written — check it against the numbers"])
        expect(detail).toContain(text);
    }
    const noData = render(<Teams feed={{ ...live, aiInsights: [] }} teams={teams} now={NOW} />);
    // Off: no empty column, card or reminder. On but not run yet: it says what to wait for.
    expect(noData).not.toContain("AI rank</");
    expect(noData).not.toContain("AI insights");
    expect(render(<Teams feed={{ ...live, aiInsights: [] }} teams={teams} team={entry.team} now={NOW} />)).not.toContain("AI analysis");
    const on = { ...live, aiInsights: [], settings: { ...live.settings!, aiInsights: true } };
    expect(render(<Teams feed={on} teams={teams} now={NOW} />)).toContain("AI insights appear after");
    expect(render(<Teams feed={on} teams={teams} team={entry.team} now={NOW} />)).toContain("AI insights appear after");
    const baseline = render(<Teams feed={{ ...live, aiInsights: [{ ...data, source: "baseline" }] }} teams={teams} team={entry.team} now={NOW} />);
    expect(baseline).toContain("Computed baseline");
    expect(baseline).not.toContain("AI-written");
  });

  it("strategy: ordered partners, roles, drafted marks, own-team exclusion and empty states", () => {
    const feed = simulation(NOW);
    const data = feed.aiInsights[0]!;
    data.picks.reverse().push({ rank: 4, team: "9068", role: "first", reason: "Own robot" });
    feed.picks = [{ type: "pick", team: "2240", event: data.event, selected: true }];
    const html = render(<Strategy feed={feed} team="9068" write={async () => {}} />);
    const panel = html.split("How teams are ranked")[0]!;
    for (const text of ["AI pick list", "For team 9068", data.model, "Generated", "First", "Second", "Either", 'class="drafted"', "Taken", "Use this order"])
      expect(panel).toContain(text);
    expect(panel).toContain(data.picks[0]!.reason);
    expect(panel.indexOf("#/teams/2240")).toBeLessThan(panel.indexOf("#/teams/6391"));
    expect(panel).not.toContain("Own robot");
    expect(render(<Strategy feed={feed} team="9068" />)).not.toContain("Use this order");
    // The list itself: nobody can pick their own team, and taken teams move below it.
    const list = html.split("How teams are ranked")[1]!;
    expect(list).not.toContain('aria-label="Pick 9068"');
    expect(list).not.toContain('aria-label="Pick 2240"');
    expect(list).toContain('aria-label="Put 2240 back"');
    const plan = render(<Strategy feed={feed} team="9068" tab="match" />);
    for (const s of ["Red alliance", "Blue alliance", "Your alliance", "Could their autos collide?"]) expect(plan).toContain(s);
    expect(render(<Strategy feed={empty} team="" tab="match" />)).toContain("No schedule yet");
    expect(render(<Strategy feed={feed} team="9068" tab="compare" />)).toContain("Top 3 available");
    expect(render(<Strategy feed={empty} team="" />)).toContain("AI insights are off");
    expect(render(<Strategy feed={{ ...feed, aiInsights: [{ ...data, ownTeam: null }] }} team="" />)).toContain("doesn’t know your team number yet");
  });

  it("strategy: a verdict from AI cycles warns by tracked matches, not scouted ones", () => {
    const feed = simulation(NOW);
    const teams = feed.ai.slice(0, 6).map((a) => a.team);
    const report = feed.reports[0]!;
    feed.plan = { ...feed.plan!, schedule: [{ match: "90", teams }] };
    // One robot has plenty of reports but a single tracked match; its partners are AI-only.
    feed.reports = Array.from({ length: 6 }, (_, i) => ({ ...report, id: `r${i}`, matchNumber: String(i + 1), robotNumber: teams[0]! }));
    const tracked = (first: number) => feed.ai.map((a) => ({ ...a, summary: { ...a.summary, cyclesTeleop: 4, counted: a.team === teams[0] ? first : 6 } }));
    const plan = (first: number) => render(<Strategy feed={{ ...feed, ai: tracked(first) }} team="" tab="match" />);
    expect(plan(1)).toContain("teleop cycles together");
    expect(plan(1)).toContain("A rough guess");
    expect(plan(6)).toContain("Going by scouting");
  });

  it("teams: AI board and AI-only team pages", () => {
    const board = render(<Teams feed={live} teams={teams} now={NOW} mode="ai" />);
    expect(board).not.toContain('aria-label="Board"');
    for (const s of ["from Parallax at 2026demo", "Teleop cyc.", "Speed"]) expect(board).toContain(s);
    expect(render(<Teams feed={live} teams={teams} now={NOW} />)).toContain('aria-pressed="true">People');
    // No scout reports at all: the AI board is all there is.
    const aiOnly = { ...live, reports: [] };
    expect(render(<Teams feed={aiOnly} teams={[]} now={NOW} />)).toContain("from Parallax");
    const team = render(<Teams feed={aiOnly} teams={[]} team="9068" now={NOW} mode="ai" />);
    expect(team).not.toContain("No match reports from scouts yet");
    for (const s of ["AI match stats", "Auto routines", "AI match by match", "The robot", "Where it drives", "Typical paths", "Own zone 62%", "autos overlaid", "of 12 overall"]) expect(team).toContain(s);
    const played = live.aiMatches.filter((m) => m.robots.some((r) => r.team === "9068")).length;
    expect(team).toContain(`${played} matches overlaid`);
    // No Parallax data: no toggle.
    expect(render(<Teams feed={{ ...live, ai: [] }} teams={teams} now={NOW} mode="ai" />)).not.toContain('role="group"');
  });

  it("AI mode hides manual matches without deleting them, even before Parallax syncs", () => {
    const paths = live.aiMatches[0]!;
    const raw = {
      ...live, status: "live" as const,
      reports: ["9999", paths.match].map((matchNumber) => ({ ...reports[0]!, event: paths.event, matchNumber })),
      settings: toTeamSettings({ _id: "team-settings", matchScouting: "ai" }),
    };
    const feed = scopeFeed(raw, paths.event);
    expect(feed.reports).toEqual([]);
    expect(feed.pits).toEqual(raw.pits.filter((p) => p.event === paths.event));
    const list = render(<Matches feed={feed} fresh={none} now={NOW} />);
    expect(list).toContain(`>Q${paths.match}<`);
    for (const text of ["Q9999", "Robot problems", "Missing reports", "of 6 scouted"]) expect(list).not.toContain(text);
    const detail = render(<Matches feed={feed} match={paths.match} fresh={none} now={NOW} />);
    expect(detail).toContain("Robot paths in match");
    expect(detail).not.toContain(">Scout<");
    expect(detail).not.toContain("No reports for this match");
    const waiting = scopeFeed({ ...raw, ai: [], aiMatches: [] }, paths.event);
    expect(waiting.reports).toEqual([]);
    expect(render(<Matches feed={waiting} fresh={none} now={NOW} />)).toContain("Waiting for Parallax");
    expect(scopeFeed({ ...raw, settings: null }, paths.event).reports).toHaveLength(2);
  });

  it("matches: list and detail", () => {
    expect(render(<Matches feed={live} fresh={none} now={NOW} />)).toContain(">Q14<");
    expect(render(<Matches feed={live} match="3" fresh={none} now={NOW} />)).toContain("Match 3");
    expect(render(<Matches feed={live} match="999" fresh={none} now={NOW} />)).toContain("No reports for this match");
  });

  it("matches: Parallax's robot paths and where the teams usually drive", () => {
    const paths = live.aiMatches[0]!;
    const detail = render(<Matches feed={live} match={paths.match} fresh={none} now={NOW} />);
    // Its own paths first, with the way to the others.
    for (const s of ["On the field", "This match", "Their autos", "Where they drive", `Robot paths in match ${paths.match}`]) expect(detail).toContain(s);
    for (const r of paths.robots) expect(detail).toContain(`>${r.team}</span>`);
    // A match nobody has paths for shows how its robots usually play: the latest auto of each, on one field.
    const lineup = [...new Set(live.aiMatches.flatMap((m) => m.robots.map((r) => r.team)))].slice(0, 6);
    const plan = readPlan({ _id: `event-${paths.event}`, type: "event", event: paths.event, roster: lineup, schedule: [{ match: "77", teams: lineup }] });
    const others = render(<Matches feed={{ ...live, plan }} match="77" fresh={none} now={NOW} />);
    expect(others).toContain("The latest auto of ");
    expect(others).not.toContain("This match<");
    // A match only Parallax analysed still gets a place and a page.
    const aiOnly = { ...live, reports: [] };
    const list = render(<Matches feed={aiOnly} fresh={none} now={NOW} />);
    expect(list).toContain(`>Q${paths.match}<`);
    expect(list).toContain("Not scouted");
    const page = render(<Matches feed={aiOnly} match={paths.match} fresh={none} now={NOW} />);
    expect(page).toContain("No reports for this match");
    expect(page).toContain("Robot paths in match");
    // Without Parallax there is nothing extra.
    expect(render(<Matches feed={{ ...live, ai: [], aiMatches: [] }} match={paths.match} fresh={none} now={NOW} />)).not.toContain("On the field");
  });

  it("scout: form, match coverage, blocked and queued states", () => {
    const idle: Outbox = { pending: [], sending: false, error: null, submit: async () => "saved", retry: () => {} };
    const props = { feed: live, outbox: idle, destination: "team 9068's database", scoutingTeam: "9068", now: NOW };
    const r = reports[0]!;
    const html = render(<Scout {...props} canSave prefill={{ match: r.matchNumber, team: r.robotNumber }} />);
    for (const s of ["Scout a match", "Autonomous", "Teleop scoring", "Robot status", "Save report", `in Q${r.matchNumber} already has`, "second opinion"]) {
      expect(html).toContain(s);
    }
    expect(html).toContain("Ready");
    const planned = { ...live, plan: planSchema.parse({ type: "event", event: "2026test", schedule: [{ match: "66", teams: ["1", "2", "3", "4", "5", "6"], time: NOW / 1000 + 5 * 3600 }] }) };
    expect(render(<Scout {...props} feed={planned} canSave prefill={{ match: "66", team: "1" }} />)).toContain("isn&#x27;t due until");
    expect(html).not.toContain("Check the match number");
    const blocked = render(<Scout {...props} canSave={false} blocked={<span>Connect first</span>} prefill={{}} />);
    expect(blocked).toContain("Connect first");
    expect(blocked).toContain(`disabled="" type="submit"`);
    const doc = { _id: "m-1-1-1-aa", type: "match" as const, source: "web" as const, matchNumber: "1", scouterName: "", scoutingTeam: "9068", robotNumber: "1", autoPerformance: "3", pointScoring: "3", special: "x", text: "", timestamp: NOW };
    const queued = render(<Scout {...props} canSave outbox={{ ...idle, pending: [doc], error: "Can't reach the database right now." }} prefill={{}} />);
    expect(queued).toContain("1 waiting to upload");
    expect(queued).toContain("Retry now");
  });

  it("pit: checklist from the event roster, form, and queued reports", () => {
    const idle: Outbox = { pending: [], sending: false, error: null, submit: async () => "saved", retry: () => {} };
    const props = { feed: live, outbox: idle, canSave: true, destination: "team 9068's database", scoutingTeam: "9068", teams, now: NOW };
    const list = render(<Pit {...props} />);
    for (const s of ["Pit scouting", "<b>8</b> of 16 teams visited", "To visit <span>8</span>", "Visited <span>8</span>", "Swerve · 120 lb · 3+ autos · Park", "Team list from Parallax"]) expect(list).toContain(s);
    expect(list).toContain('href="#/pit/4146"');
    // Nobody's next match is known, so there's nobody to see first.
    expect(list).not.toContain("Before your next match");

    const form = render(<Pit {...props} team="9068" />);
    for (const s of ["Team 9068 pit report", "Drivetrain", "Swerve", "Auto starts", "Endgame", "Save pit report", "Last pit visit", "AI match stats", "Start from it"])
      expect(form).toContain(s);
    expect(form).not.toContain("treat these numbers with care");
    const thin = live.ai.map((a) => ({ ...a, summary: { ...a.summary, lowData: true } }));
    expect(render(<Pit {...props} feed={{ ...live, ai: thin }} team="9068" />)).toContain("treat these numbers with care");
    // The page already says which team it's for; only a blank report asks.
    expect(form).not.toContain('id="pit-team"');
    const blank = render(<Pit {...props} team="new" />);
    for (const s of ['id="pit-team"', "Enter a team number"]) expect(blank).toContain(s);

    const doc = buildPitDoc({ ...blankPitForm("4146", "Ada"), drivetrain: "Tank" }, "9068", NOW, "abcdef");
    const queued = render(<Pit {...props} outbox={{ ...idle, pending: [doc] }} />);
    expect(queued).toContain("<b>9</b> of 16 teams visited");
    expect(queued).toContain("1 waiting to upload");
    expect(queued).toContain("Waiting to upload");

    expect(render(<Pit {...props} feed={empty} />)).toContain("No team list yet");
    const blocked = render(<Pit {...props} team="9068" canSave={false} blocked={<span>Connect first</span>} />);
    expect(blocked).toContain("Connect first");
  });

  it("pit: the next match's teams come first, partners before opponents", () => {
    const outbox: Outbox = { pending: [], sending: false, error: null, submit: async () => "saved", retry: () => {} };
    const feed = { ...live, pits: [], plan: demoPlan(NOW) };
    const props = { feed, outbox, canSave: true, destination: "", scoutingTeam: "9068", teams, now: NOW };
    const next = nextGame(eventGames(feed, null), "9068")!;
    const red = next.teams.indexOf("9068") < 3;
    const partners = next.teams.filter((t, i) => t !== "9068" && i < 3 === red);
    const opponents = next.teams.filter((_, i) => i < 3 !== red);

    const [, first = "", rest = ""] = render(<Pit {...props} />).split("<section");
    expect(first).toContain(`Before your next match, ${matchName(next.match)}`);
    expect(Array.from(first.matchAll(/team-num">(\d+)/g), (m) => m[1])).toEqual([...partners, ...opponents]);
    expect(first.split("With you")).toHaveLength(3);
    expect(first.split("Against you")).toHaveLength(4);
    expect(rest).toContain("To visit");
    for (const t of next.teams.filter((t) => t !== "9068")) expect(rest).not.toContain(`href="#/pit/${t}"`);
    // Its form says so too.
    expect(render(<Pit {...props} team={opponents[0]!} />)).toContain(`against you in ${matchName(next.match)}, your next match`);
  });

  it("gpu: says when local AI has taken over from an account that can't rank", () => {
    const settings = toTeamSettings({ _id: "team-settings", activeEvent: "2026cocc", aiInsights: true, aiInsightsSetup: "account" });
    const machine = (id: string, insights: object, over = {}) =>
      toGpuStatus({ _id: id, type: "gpu", name: id, updatedAt: NOW, intervalS: 60, insights: { at: NOW, message: "", model: null, device: null, ...insights }, ...over })!;
    const local = (state = "ok") => machine("gpu-shop", { state, covering: true });
    const account = (state: string, over = {}) => machine("gpu-pc-account", { state, via: "claude", message: "Usage limit reached" }, { role: "insights", ...over });
    const page = (...gpus: ReturnType<typeof machine>[]) => render(<Gpu feed={{ ...live, settings, gpus }} hosted now={NOW} />);
    const html = page(account("error"), local());
    expect(html).toContain("Usage limit reached");
    expect(html).toContain("has taken over");
    expect(page(account("ok", { updatedAt: NOW - 3_600_000 }), local())).toContain("has taken over");
    expect(page(account("ok"), local())).not.toContain("has taken over");
    expect(page(account("error"), local("error"))).not.toContain("has taken over");
  });

  it("gpu: says AI ranking stopped, not that a computer with a working runner is offline", () => {
    const settings = toTeamSettings({ _id: "team-settings", activeEvent: "2026cocc", aiInsights: true, aiInsightsSetup: "account" });
    const machine = (id: string, updatedAt: number, insights: object) =>
      toGpuStatus({ _id: id, type: "gpu", name: "Shop PC", updatedAt, intervalS: 60, insights: { at: NOW, message: "", model: null, device: null, ...insights } })!;
    const quiet = (insights = {}) => machine("gpu-shop-pc-account", NOW - 3 * 3_600_000, { state: "ok", via: "chatgpt", ...insights });
    const page = (...gpus: ReturnType<typeof machine>[]) => render(<Gpu feed={{ ...live, settings, gpus }} hosted now={NOW} />).replace(/<!-- -->/g, "");
    const on = page(quiet(), machine("gpu-shop-pc", NOW, { state: "waiting" }));
    expect(on).toContain("AI ranking isn&#x27;t running on Shop PC. The computer itself is on. Open Resonance Desktop there");
    expect(on).not.toContain("Shop PC is offline");
    expect(on).toContain("Last ran on Shop PC.");
    expect(page(quiet())).toContain("Last heard from it 3 h ago. Turn the computer on if it&#x27;s off");
    expect(page(quiet({ state: "error", message: "Sign in again" }))).toContain("AI ranking stopped after an error on Shop PC. Sign in again.");
  });

  it("gpu: live machine, Parallax progress, charts and readings", () => {
    const html = render(<Gpu feed={live} hosted now={NOW} />);
    for (const s of ["Vast RTX 5090", "Online", "GPU load", "GPU memory in use", "Temperature", "Power draw", "Q15", "Tracking robots", "43%, about 3 min left", "of 72 matches", "1 being analysed", "$2.46 so far", "Readings table", "Vast.ai"])
      expect(html).toContain(s);
    expect(html).toMatch(/class="frame done"[^>]*aria-label="Q14, analysed"/);
    expect(html).toMatch(/class="frame working"[^>]*title="Q15, being analysed"/);
    expect(render(<Gpu feed={live} hosted now={NOW + 10 * 60_000} />)).toContain("Offline · last seen 10 min ago");
    const quiet = render(<Gpu feed={live} hosted now={NOW + 10 * 60_000} />);
    for (const s of ["Nothing running", "Vast RTX 5090 went offline 10 min ago."]) expect(quiet).toContain(s);
    // Readings from before it went quiet aren't what it's doing now.
    for (const s of ["being analysed", "Tracking robots", 'class="gauges"']) expect(quiet).not.toContain(s);
    expect(render(<Gpu feed={live} hosted now={NOW + 3 * 86_400_000} />)).toContain("No GPU machine connected");
    expect(render(<Gpu feed={empty} hosted now={NOW} />)).toContain("No GPU machine connected");
    expect(render(<Gpu feed={loading} hosted now={NOW} />)).not.toContain("No GPU machine connected");
  });

  it("ai: the videos say what a run is doing, and only link to the event being shown", () => {
    const EV = "2026cocc";
    const runner = (over: object) =>
      toGpuStatus({
        _id: "gpu-home",
        type: "gpu",
        name: "Home server",
        role: "coordinator",
        updatedAt: NOW - 5_000,
        intervalS: 15,
        gpus: [],
        runner: { id: "home", event: EV, startedAt: NOW - 3_600_000, endedAt: null, limits: { gpus: ["default"], maxPods: 1, maxHours: 6 }, pods: [], ...over },
      })!;
    const team = { ...live.ai[0]!, event: EV };
    // A rented GPU keeps reporting until it's given back.
    const rented = toGpuStatus({
      _id: "gpu-home-a",
      type: "gpu",
      name: "RTX 5090",
      role: "rented",
      rentedBy: "home",
      updatedAt: NOW - 5_000,
      intervalS: 15,
      gpus: [],
      parallax: { url: "runpod:a", reachable: true, event: EV },
    })!;
    const page = (gpu: ReturnType<typeof runner>, viewing?: string, activeEvent = EV) => {
      const settings = toTeamSettings({ _id: "team-settings", activeEvent });
      const html = render(<Gpu feed={{ ...live, status: "live", settings, ai: [team], aiMatches: [], gpus: [gpu, rented] }} viewing={viewing} hosted now={NOW} />);
      return html.slice(html.indexOf('class="videos-top"'), html.indexOf('class="frames-key'));
    };
    expect(page(runner({ state: "running" }))).toContain("Waiting for the next video");
    for (const state of ["stopping", "finishing"]) {
      const html = page(runner({ state }));
      expect(html).toContain("Collecting the last results.");
      expect(html).not.toContain("Nothing running");
    }
    const pods = [{ id: "a", status: "ready", costPerHour: 1 }];
    const leftover = page(runner({ state: "idle", endedAt: NOW - 60_000, pods }));
    expect(leftover).toContain("GPUs may still be billing");
    expect(leftover).not.toContain("Nothing running");
    expect(page(runner({ state: "idle", mode: "local", endedAt: NOW - 60_000, pods }))).toContain("Nothing running");

    const done = team.matches[0]!.match;
    expect(page(runner({ state: "idle" }))).toContain(`href="#/matches/${done}"`);
    // The match pages would open this number at the event being looked back at.
    const elsewhere = page(runner({ state: "idle" }), "2025old");
    expect(elsewhere).toContain(`${matchName(done)}, analysed`);
    expect(elsewhere).not.toContain("#/matches/");
    // Until there's an active event, both go by the newest one with AI results.
    expect(page(runner({ state: "idle" }), "", "")).toContain(`href="#/matches/${done}"`);
  });

  it("gpu: a runner starts and stops RunPod GPUs for an event", () => {
    const runnerDoc = (runner: Record<string, unknown>, over: Record<string, unknown> = {}) =>
      toGpuStatus({
        _id: "gpu-home-server",
        type: "gpu",
        name: "Home server",
        role: "coordinator",
        host: "nas",
        updatedAt: NOW - 5_000,
        intervalS: 15,
        gpus: [],
        parallax: { url: "http://127.0.0.1:8004", reachable: true, event: "2026cocc", analysed: 9, teams: [] },
        runner: {
          id: "home-server",
          state: "idle",
          limits: { gpus: ["default", "NVIDIA GeForce RTX 5090", "NVIDIA RTX PRO 4500 Blackwell"], maxPods: 3, maxHours: 10 },
          ...runner,
        },
        ...over,
      })!;
    const send = async () => "c1";
    const admin = { blocked: null, send };
    const feed = (...gpus: ReturnType<typeof runnerDoc>[]) => ({ ...live, gpus });

    const idle = render(<Gpu feed={feed(runnerDoc({}))} hosted now={NOW} control={admin} />);
    for (const s of ["Home server", "Runner · rents GPUs on RunPod", "Start an event run", "Event key", "2026cocc", "48 GB card (Parallax picks)", "RTX PRO 4500 Blackwell", "3 GPUs", "Start"])
      expect(idle).toContain(s);
    expect(idle).not.toContain("being analysed");
    for (const s of ["Not running", "No GPUs rented, nothing billing.", "Nothing running"]) expect(idle).toContain(s);

    const running = runnerDoc({
      state: "running",
      step: "live",
      event: "2026cocc",
      gpu: "NVIDIA GeForce RTX 5090",
      count: 2,
      hours: 8,
      startedAt: NOW - 90 * 60_000,
      cost: 2.67,
      message: "Started by Ada.",
      log: ["[pod-a] 2026cocc_qm7 42%"],
      pods: [
        { id: "pod-a1b2c3d4e5", status: "ready", gpu: "NVIDIA GeForce RTX 5090", costPerHour: 0.89, cost: 1.34, match: "2026cocc_qm7" },
        { id: "pod-b", status: "bootstrapping", gpu: "NVIDIA GeForce RTX 5090", costPerHour: 0.89, cost: 1.33, match: null },
      ],
    });
    const pod = toGpuStatus({
      _id: "gpu-home-server-pod-b",
      type: "gpu",
      name: "RTX 5090 · pod-b",
      provider: "runpod",
      role: "rented",
      rentedBy: "home-server",
      podStatus: "bootstrapping",
      gpuError: "Starting up: no SSH address yet.",
      updatedAt: NOW - 5_000,
      startedAt: NOW - 90 * 60_000,
      costPerHour: 0.89,
      gpus: [],
    })!;
    const busy = render(<Gpu feed={feed(pod, running)} hosted now={NOW} control={admin} />);
    for (const s of ["Running", "2 of 2 × RTX 5090", "1 h 30 min", "$2.67", "$1.78/h now", "pod-a1b2", "Q7", "Stop and give the GPUs back", "Started by Ada.", "Parallax output", "rented by home-server", "Setting up (bootstrapping)", "so far, 1 h 30 min at $0.89/h"])
      expect(busy).toContain(s);
    expect(busy.indexOf("Home server")).toBeLessThan(busy.indexOf("RTX 5090 · pod-b"));
    for (const s of ["Running now", "2 GPUs rented · analysing Q7 · $1.78/h", "Q7, being analysed"]) expect(busy).toContain(s);
    expect(busy).not.toContain("Nothing running");
    expect(busy).not.toContain("Event key");

    const stale = render(<Gpu feed={feed(running)} hosted now={NOW + 3_600_000} control={admin} />);
    expect(stale).toContain("1 h 30 min");
    expect(stale).toContain("$2.67");
    expect(stale).not.toContain("/h now");
    expect(stale).toContain("RunPod may still be billing");
    expect(stale).toContain("Status unknown");
    expect(stale).not.toContain("Running now");
    const resumed = runnerDoc({ ...running.runner, runtimeMs: 600_000 });
    expect(render(<Gpu feed={feed(resumed)} hosted now={NOW} control={admin} />)).toContain("10 min");

    const member = render(<Gpu feed={feed(running)} hosted now={NOW} control={{ blocked: "Only team admins can start or stop the runner, since it rents GPUs.", send }} />);
    expect(member).toContain("Only team admins");
    expect(member).not.toContain("Stop and give the GPUs back");
    expect(render(<Gpu feed={feed(running)} hosted now={NOW + 10 * 60_000} control={admin} />)).toContain("The runner is offline");

    const failed = render(
      <Gpu feed={feed(runnerDoc({ state: "error", event: "2026cocc", startedAt: NOW - 600_000, endedAt: NOW - 300_000, message: "No GPU came up." }))} hosted now={NOW} control={admin} />,
    );
    for (const s of ["No GPU came up.", "Ran for", "Event key", "Not running"]) expect(failed).toContain(s);

    // Ended, but a GPU was never confirmed given back: say so, and don't call the run current.
    const leftover = render(
      <Gpu
        feed={feed(runnerDoc({ ...running.runner, state: "error", endedAt: NOW - 300_000, cost: 3.65, message: "Some GPUs may still be running. Check RunPod's console." }))}
        hosted
        now={NOW}
        control={admin}
      />,
    );
    for (const s of ["Not running, but GPUs may still be billing", "2 GPUs not confirmed given back", "Ran for", "$3.65", "Check the runs below"]) expect(leftover).toContain(s);
    expect(leftover).not.toContain("Running now");
    expect(leftover).not.toContain("/h now");

    const finished = render(<Gpu feed={feed(runnerDoc({ state: "idle", event: "2026cocc", startedAt: NOW - 4 * 3_600_000, endedAt: NOW - 3_600_000, runtimeMs: 3 * 3_600_000, cost: 3.65 }))} hosted now={NOW} control={admin} />);
    for (const s of ["Not running", "2026cocc, 3 h, $3.65", "ended 1 h ago"]) expect(finished).toContain(s);
  });

  it("gpu: a team's own computer runs events without renting", () => {
    const own = { matchScouting: "ai" as const, gpuSource: "own" as const, updatedAt: 0, updatedBy: "", setupAt: null, setupBy: "" };
    const info = { online: true, gpus: ["default"], maxPods: 2, maxHours: 10 };
    const admin = { blocked: null, send: async () => "c1" };
    // Own computer picked, none connected yet: no RunPod card, a pointer to the connect command.
    const waiting = render(<Gpu feed={{ ...empty, settings: own }} hosted now={NOW} cloud={{ info, control: admin }} />);
    expect(waiting).toContain("Connect your computer");
    expect(waiting).toContain("Open setup");
    expect(waiting).not.toContain("Cloud GPUs");

    const pc = toGpuStatus({
      _id: "gpu-team-pc",
      type: "gpu",
      name: "Team PC",
      role: "coordinator",
      host: "burgerpc",
      updatedAt: NOW - 5_000,
      intervalS: 15,
      gpus: [{ index: 0, name: "AMD Radeon RX 7800 XT", util: 41, memUsedMb: 10240, memTotalMb: 16368, tempC: 61, powerW: 187 }],
      parallax: { url: "http://127.0.0.1:8004", reachable: true, event: "2026cocc", analysed: 3, teams: [] },
      insights: { state: "ok", at: NOW - 120_000, model: "Qwen", device: "cuda", message: "12 ranked" },
      runner: { id: "team-pc", mode: "local", state: "idle", limits: { gpus: [], maxPods: 1, maxHours: 12, local: true }, pods: [] },
    })!;
    expect(pc.runner?.mode).toBe("local");
    const hybrid = { ...own, gpuSource: "cloud" as const, aiInsightsSetup: "hybrid" as const, aiInsights: true, activeEvent: "2026cocc" };
    const ranking = { ...pc, insights: { ...pc.insights!, state: "running" as const } };
    const split = render(<Gpu feed={{ ...live, settings: hybrid, gpus: [ranking] }} hosted now={NOW} control={admin} cloud={{ info, control: admin }} />);
    for (const label of ["Cloud GPUs", "Local AI running", "Local AI insights", "Team PC", "ranking teams now", "RX 7800 XT"]) expect(split).toContain(label);
    expect(split).not.toContain("AI insights on this run");
    expect(split).not.toContain("analyses them on this computer");
    expect(split.match(/>Start</g)).toHaveLength(1);
    const result = { ...live.aiInsights[0]!, event: hybrid.activeEvent };
    const caughtUp = { ...pc, insights: { ...pc.insights!, state: "skipped" as const, message: "Inputs unchanged.", nextAt: NOW + 120_000 } };
    const status = render(<Gpu feed={{ ...live, settings: hybrid, aiInsights: [result], gpus: [caughtUp] }} now={NOW} hosted />);
    for (const label of ["Team PC is up to date", "Next check in 2 min", `${result.rankings.length} ranked`, `${result.picks.length} picks`]) {
      expect(status).toContain(label);
    }
    const offline = render(<Gpu feed={{ ...live, settings: hybrid, gpus: [{ ...ranking, updatedAt: NOW - 600_000 }] }} now={NOW} hosted />);
    expect(offline).toContain("Local AI offline");
    expect(offline).not.toContain("ranking teams now");
    const noEvent = render(<Gpu feed={{ ...live, settings: { ...hybrid, activeEvent: "" }, gpus: [pc] }} now={NOW} hosted />);
    expect(noEvent).toContain('href="#/events"');
    expect(noEvent).not.toContain("ranked</a>");
    const idle = render(<Gpu feed={{ ...live, settings: own, gpus: [pc] }} hosted now={NOW} control={admin} cloud={{ info, control: admin }} />);
    for (const text of ["AI insights: up to date.", "12 ranked", "Qwen on cuda, 2 min ago"]) expect(idle).toContain(text);
    for (const s of ["Team PC", "Runner · runs Parallax on this computer&#x27;s GPU", "Event key", "Start", "analyses them on this computer", "RX 7800 XT", "10.0 GB"])
      expect(idle).toContain(s);
    for (const s of ["How many", "RunPod", "Connect your computer", "Cloud GPUs", "AI insights on this run"]) expect(idle).not.toContain(s);

    const running = toGpuStatus({ ...(pc as unknown as Record<string, unknown>), _id: "gpu-team-pc", type: "gpu",
      parallax: { ...pc.parallax, job: { id: "j9", match: "2026cocc_qm9", progress: 0.45, message: "Tracking robots" } },
      runner: { id: "team-pc", mode: "local", state: "running", event: "2026cocc", startedAt: NOW - 3_600_000, endedAt: null, hours: 8, limits: { maxPods: 1, maxHours: 12, local: true }, pods: [] } })!;
    const busy = render(<Gpu feed={{ ...live, settings: own, gpus: [running] }} hosted now={NOW} control={admin} />);
    for (const s of ["Running now", "On this computer&#x27;s GPU", "Stops following the event at", ">Stop<", "Tracking robots", "45%"]) expect(busy).toContain(s);
    for (const s of ["give the GPUs back", "GPU cost"]) expect(busy).not.toContain(s);
    const calibrating = toGpuStatus({ ...(pc as unknown as Record<string, unknown>), _id: "gpu-team-pc", type: "gpu",
      runner: { id: "team-pc", mode: "local", state: "running", step: "calibrate", event: "2026cocc", startedAt: NOW - 60_000, endedAt: null, hours: 8, limits: { maxPods: 1, maxHours: 12, local: true }, pods: [] } })!;
    expect(render(<Gpu feed={{ ...live, settings: own, gpus: [calibrating] }} hosted now={NOW} control={admin} />)).toContain("Calibrating the event&#x27;s cameras");
  });

  it("gpu: cloud GPUs for a team, before and during a run", () => {
    const info = { online: true, gpus: ["default", "NVIDIA GeForce RTX 5090"], maxPods: 2, maxHours: 10 };
    const admin = { blocked: null, send: async () => "c1" };
    const first = render(<Gpu feed={empty} hosted now={NOW} cloud={{ info, control: admin }} />);
    for (const s of ["Cloud GPUs", "Rented on your team&#x27;s RunPod account", "Runner online", "Start an event run", "48 GB card (Parallax picks)", "RTX 5090", "2 GPUs", "Or run Parallax on a GPU of your own"])
      expect(first).toContain(s);
    expect(first).not.toContain("No GPU machine connected");
    expect(first).toMatch(/<input[^>]*aria-label="AI insights on this run"[^>]*disabled/);
    const opted = render(<Gpu feed={{ ...empty, settings: toTeamSettings({ _id: "team-settings", aiInsights: true }) }} hosted now={NOW} cloud={{ info, control: admin }} />);
    for (const s of ["No extra GPU", "over SSH", "1–6 GB", "Setup time may be billed"]) expect(opted).toContain(s);
    const settings = toTeamSettings({ _id: "team-settings", aiInsights: false });
    const disabled = render(<Gpu feed={{ ...empty, settings }} hosted now={NOW} cloud={{ info, control: admin }} />);
    expect(disabled).toMatch(/<input[^>]*aria-label="AI insights on this run"[^>]*disabled/);
    expect(disabled).toContain("AI insights are off in Settings");

    const noKeys = render(
      <Gpu feed={empty} hosted now={NOW} cloud={{ info, control: { blocked: "Add the team's RunPod, Hugging Face and The Blue Alliance keys in Settings → AI insights → RunPod first.", send: admin.send } }} />,
    );
    expect(noKeys).toContain("Settings → AI insights → RunPod first.");
    expect(noKeys).not.toContain("Event key");
    const offline = render(<Gpu feed={empty} hosted now={NOW} cloud={{ info: { ...info, online: false }, control: admin }} />);
    expect(offline).toContain("Runner offline");

    // With the team's RunPod key: every 32-48 GB card RunPod lists, with its price.
    const prices = {
      cloud: "SECURE",
      memory: [32, 48] as [number, number],
      options: [
        { id: "NVIDIA A40", name: "A40", memory: 48, price: 0.59, availability: "NONE" as const },
        { id: "NVIDIA RTX PRO 4500 Blackwell", name: "RTX PRO 4500", memory: 32, price: 0.64, availability: "LOW" as const },
        { id: "NVIDIA GeForce RTX 5090", name: "RTX 5090", memory: 32, price: 0.89, availability: "HIGH" as const },
      ],
      parallaxPrice: { min: 0.59, max: 1.09 },
    };
    const priced = render(<Gpu feed={empty} hosted now={NOW} cloud={{ info: { ...info, memory: [32, 48] }, control: admin, prices }} />);
    for (const s of [
      "Any free 48 GB card (Parallax picks) · $0.59–1.09/h",
      "RTX 5090 · 32 GB · $0.89/h",
      "RTX PRO 4500 · 32 GB · $0.64/h · few free",
      "A40 · 48 GB · $0.59/h · none free now",
      "About $10.90 for 1 × 10 h",
    ])
      expect(priced).toContain(s);
    expect(priced).toMatch(/<option value="NVIDIA A40" disabled="">/);
    const noPrices = render(<Gpu feed={empty} hosted now={NOW} cloud={{ info, control: admin, prices: null, pricesError: "RunPod no longer accepts the team's API key." }} />);
    expect(noPrices).toContain("Only Parallax&#x27;s own choice for now");
    expect(offline).toContain("The runner is offline");

    // A Start the runner turned down shows as a warning, not small print.
    const refused = toGpuStatus({
      _id: "gpu-cloud",
      type: "gpu",
      name: "Cloud GPUs",
      role: "coordinator",
      updatedAt: NOW - 5_000,
      intervalS: 15,
      gpus: [],
      runner: { id: "cloud", state: "idle", message: "RunPod has no L40S free right now. Pick another card, or try again later.", alert: true, limits: { gpus: ["default"], maxPods: 2, maxHours: 10 }, pods: [] },
    })!;
    expect(refused.runner!.alert).toBe(true);
    const refusedPage = render(<Gpu feed={{ ...empty, gpus: [refused] }} hosted now={NOW} cloud={{ info, control: admin }} />);
    expect(refusedPage).toMatch(/class="t-body-sm c-warning"[^>]*>RunPod has no L40S free right now/);

    const doc = toGpuStatus({
      _id: "gpu-cloud",
      type: "gpu",
      name: "Cloud GPUs",
      role: "coordinator",
      updatedAt: NOW - 5_000,
      intervalS: 15,
      gpus: [],
      parallax: { url: "http://127.0.0.1:8100", reachable: true, event: "2026cocc", analysed: 4, teams: [] },
      insights: { state: "waiting", at: NOW - 60_000, model: "Qwen", device: "cuda", message: "Waiting for an idle pod" },
      runner: {
        id: "cloud",
        state: "running",
        event: "2026cocc",
        count: 1,
        hours: 6,
        startedAt: NOW - 600_000,
        cost: 0.1,
        limits: { gpus: ["default"], maxPods: 2, maxHours: 10 },
        pods: [{ id: "pod-a", status: "ready", gpu: "NVIDIA A40", costPerHour: 0.59, cost: 0.1, match: "2026cocc_qm3" }],
      },
    })!;
    const running = render(<Gpu feed={{ ...live, gpus: [doc, ...live.gpus] }} hosted now={NOW} cloud={{ info, control: admin }} />);
    for (const s of ["Cloud GPUs", "Running", "1 of 1 × A40", "Stop and give the GPUs back", "Q3, being analysed", "Vast RTX 5090"]) expect(running).toContain(s);
    expect(running).toContain("AI insights: waiting.");
    expect(running).toContain("Waiting for an idle pod");
    expect(running).not.toContain("AI insights on this run");
    expect(running.indexOf('aria-label="Cloud GPUs"')).toBeLessThan(running.indexOf('aria-label="Vast RTX 5090"'));
    expect(running.match(/Running now/g)).toHaveLength(1);

    const stale = render(<Gpu feed={{ ...empty, gpus: [doc] }} hosted now={NOW + 3_600_000} cloud={{ info, control: admin }} />);
    expect(stale).toContain("10 min");
    expect(stale).toContain("$0.10");
    expect(stale).not.toContain("/h now");
    expect(stale).toContain("RunPod may still be billing");

    // Runner down mid-run: Stop still works, since the sign-in service gives the GPUs back itself.
    const down = render(<Gpu feed={{ ...live, gpus: [doc, ...live.gpus] }} hosted now={NOW} cloud={{ info: { ...info, online: false }, control: admin }} />);
    for (const s of ["Runner offline", "Stop shuts the GPUs down from here", "Stop and give the GPUs back"]) expect(down).toContain(s);
    expect(down).not.toContain("Start and Stop work again");
  });

  it("local settings: database, mode and the agent command", () => {
    expect(localSettings({ settings: defaultSettings(), feed: empty, onSave: () => {} })).toContain("enable_cors");
    const connected = { ...defaultSettings(), source: "couch" as const, url: "http://10.0.0.5:5984", db: "scouting" };
    const html = localSettings({ settings: connected, feed: { ...live, status: "live", settings: { matchScouting: "ai", updatedAt: NOW - 60_000, updatedBy: "Dashboard", setupAt: null, setupBy: "" } }, onSave: () => {}, onSaveMode: async () => {}, now: NOW });
    for (const s of ["Match scouting", "by Dashboard", "Works offline"]) expect(html).toContain(s);
    expect(html).not.toContain("resonance-agent.py");
    const insights = render(<InsightsSettings feed={live} local={connected} onSave={async () => {}} />);
    for (const s of ["--couch http://10.0.0.5:5984 --db scouting", "resonance-agent.py", "Enable AI insights"]) expect(insights).toContain(s);
    expect(html).toMatch(/checked=""[^>]*\/?>\s*<span class="mode-text"><span class="t-label-lg">AI does matches/);
    // No USB sync on this server: how to get it, and how to set up a tablet.
    for (const s of ["Tablets over USB", "Not running", "USB_SYNC=on", "python3 usb/resonance_usb.py", "USB debugging", 'href="docs/self-hosting/#getting-reports-off-the-tablets"'])
      expect(html).toContain(s);
  });

  it("settings sidebar: each person's pages, with the open one marked", () => {
    const pages = (ctx: SettingsContext) => settingsGroups(ctx).flatMap((g) => g.links.map((l) => l.page));
    const admin = settingsGroups({ hosted: true, admin: true, connected: true });
    expect(pages({ hosted: true, admin: true, connected: true })).toEqual(["team", "members", "alerts", "match-scouting", "ai-insights", "blue-alliance", "tablets", "offline", "profile"]);
    expect(pages({ hosted: true, admin: false, connected: true })).not.toContain("alerts");
    expect(pages({ hosted: false, admin: false, connected: true })).toEqual(["database", "match-scouting", "ai-insights", "blue-alliance", "usb", "offline"]);
    expect(pages({ hosted: false, admin: false, connected: false })).toEqual(["database", "ai-insights", "blue-alliance"]);
    // A page this person can't open falls back to the first.
    expect(settingsPage(admin, { page: "alerts" })).toBe("alerts");
    expect(settingsPage(admin, { discord: "linked" })).toBe("alerts");
    expect(settingsPage(admin, {})).toBe("team");
    expect(settingsPage(admin, { page: "usb" })).toBe("team");
    expect(settingsPage(settingsGroups({ hosted: true, admin: false, connected: true }), { page: "alerts" })).toBe("team");
    const html = render(
      <SettingsLayout groups={admin} page="tablets" requests={2}>
        body
      </SettingsLayout>,
    );
    expect(html).toMatch(/href="#\/settings\/tablets" aria-current="page"/);
    for (const s of ['aria-label="Members, 2 pending"', 'aria-expanded="true"', "<h1 class=\"sr-only\">Tablets</h1>", "body"]) expect(html).toContain(s);
  });

  it("local settings: tablets plugged in by USB", () => {
    const connected = { ...defaultSettings(), source: "couch" as const, url: "/couchdb", db: "scouting" };
    const tablet = { key: "1a2b3c4d", model: "SM X210", state: "ready", connected: true, lastSeen: NOW - 2_000, lastPull: NOW - 5_000, reports: 14, added: 3, missing: 0, message: "", tunnel: true };
    const usb = {
      updatedAt: NOW - 20_000,
      intervalS: 60,
      adbError: null,
      dashboardPort: 8080 as number | null,
      tablets: [
        tablet,
        { ...tablet, key: "5e6f7a8b", model: "Lenovo Tab M10", state: "unauthorized", lastPull: null, reports: 0, added: 0, message: "Unlock the tablet and tap Allow (tick Always allow).", tunnel: false },
        { ...tablet, key: "9c0d1e2f", model: "Galaxy Tab A9", connected: false, lastSeen: NOW - 2 * 3_600_000, reports: 9 },
      ],
    };
    const html = localSettings({ settings: connected, feed: { ...live, status: "live", usb }, onSave: () => {}, now: NOW });
    expect(html).toContain("The Blue Alliance");
    expect(html).toContain("Kept in this browser only");
    for (const s of [
      "Running",
      "SM X210",
      "14 reports on the tablet · 3 new · checked just now · the app syncs over the cable",
      "Synced",
      "Tap Allow on the tablet",
      "Unlock the tablet and tap Allow",
      "Last plugged in 2h ago · 9 reports on it",
      "Unplugged",
      "http://localhost:8080",
    ])
      expect(html).toContain(s);
    expect(localSettings({ settings: connected, feed: { ...live, status: "live", usb: { ...usb, dashboardPort: null } }, onSave: () => {}, now: NOW })).not.toContain(
      "Scouting in a browser instead",
    );
    expect(localSettings({ settings: connected, feed: { ...live, status: "live", usb: { ...usb, tablets: [] } }, onSave: () => {}, now: NOW })).toContain("No tablets plugged in yet");
    const stale = localSettings({ settings: connected, feed: { ...live, status: "live", usb }, onSave: () => {}, now: NOW + 3_600_000 });
    for (const s of ["Stopped", "stopped reporting 1h ago"]) expect(stale).toContain(s);
  });

  it("sign-in, sign-up and OAuth return", () => {
    const client = new AuthClient("https://auth.example/");
    const props = { client, onSignedIn: () => {}, onDemo: () => {} };
    const login = render(<Login {...props} notice="Your session ended. Sign in again." />);
    for (const s of ["Sign in", "Email", "Your session ended", "Create an account"]) expect(login).toContain(s);
    expect(render(<SignUp {...props} />)).toContain("Next you&#x27;ll set up your team");
    expect(render(<AuthCallback client={client} error="Sign-in was cancelled." onSignedIn={() => {}} />)).toContain("Sign-in was cancelled.");
    expect(render(<AuthCallback client={client} code="abc" onSignedIn={() => {}} />)).toContain("Signing you in");
    expect(render(<AuthShell>{null}</AuthShell>)).toContain("Help and docs");
    expect(login).toContain("#/forgot");
    expect(render(<ForgotPassword client={client} />)).toContain("Email me a reset link");
    const reset = render(<ResetPassword client={client} token="tok" onSignedIn={() => {}} />);
    for (const s of ["Choose a new password", "Confirm password", "signs out every other device"]) expect(reset).toContain(s);
    expect(render(<ResetPassword client={client} onSignedIn={() => {}} />)).toContain("missing its code");
  });

  it("alerts settings say how adding the Discord bot went", () => {
    const session = new Session(new AuthClient("https://auth.example"), "rt", { onMe() {}, onExpired() {} });
    expect(render(<AlertsCard session={session} team={9068} discordResult="server_taken" />)).toContain("already linked to another team");
    expect(render(<AlertsCard session={session} team={9068} />)).toContain("Loading");
    expect(render(<AlertsCard session={session} team={9068} />)).toContain("pick-list problems");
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
    const html = hostedSettings({ session, me, feed: live, couchUrl: "https://db.example/", onSignOut: () => {}, onSaveMode: async () => {} });
    for (const s of ["FRC 9068", "Rename team", "Setup guide", "Members", "Invite teammates", "Send invite", "#/signup", "Tablets", "team-9068-sync", "https://db.example", "Change password", "Match scouting", "AI does matches"]) {
      expect(html).toContain(s);
    }
    expect(html).not.toContain("Create connection key");
    const ownFeed = { ...live, settings: { matchScouting: "ai" as const, gpuSource: "own" as const, updatedAt: 0, updatedBy: "", setupAt: null, setupBy: "" } };
    const ownHtml = hostedSettings({ session, me, feed: ownFeed, couchUrl: "https://db.example/", onSignOut: () => {}, onSaveMode: async () => {} });
    expect(ownHtml).not.toContain("Connect your computer");
    const localSetup = render(<InsightsSettings hosted={{ session, team: 9068, admin: true }} feed={ownFeed} onSave={async () => {}} />);
    for (const s of ["Connect your computer", "Parallax", "Create connection key"]) expect(localSetup).toContain(s);
    expect(localSetup).not.toContain("RunPod API key");
    expect(html).toContain("Not set yet, so it&#x27;s People and AI.");
    const member = hostedSettings({ session, me: { ...me, team: { ...team, role: "member" } }, feed: live, couchUrl: "https://db.example", onSignOut: () => {} });
    expect(member).not.toContain('role="switch" aria-label="AI insights"');
    expect(member).not.toContain("Rename team");
    expect(member).not.toContain("Setup guide");
    expect(member).not.toContain("Send invite");
    expect(member).toContain("Send people the sign-up link");
    expect(member).not.toContain("team-9068-sync");
    expect(member).not.toContain("Create connection key");
    expect(member).toContain("A team admin can change this.");

    // Cloud GPUs, when the site offers them.
    const info = { online: true, gpus: ["default"], maxPods: 2, maxHours: 10 };
    const keys = {
      configured: true,
      ready: false,
      keys: {
        runpod: { set: true as const, last4: "Y123", checkedAt: NOW, detail: null },
        hf: { set: true as const, last4: "sam3", checkedAt: NOW, detail: "Account ada-hf" },
        tba: { set: false as const },
        jev: { set: false as const },
      },
      updatedAt: NOW,
      updatedBy: "Ada",
    };
    const cloud = { info, keys, reloadKeys: () => {}, setKeys: () => {}, prices: null, pricesError: null };
    const main = hostedSettings({ session, me, feed: live, couchUrl: "https://db.example", onSignOut: () => {}, cloud });
    expect(main).not.toContain("RunPod API key");
    expect(main).toContain("The Blue Alliance key");
    const withCloud = render(<InsightsSettings hosted={{ session, team: 9068, admin: true, cloud }} feed={live} onSave={async () => {}} />);
    for (const s of ["Cloud GPUs", "Needs keys", "RunPod API key · saved, ends in Y123", "Account ada-hf", "The Blue Alliance key", "Jev token (optional)", "Check and save", "Remove all"])
      expect(withCloud).toContain(s);
    expect(withCloud).not.toContain("rpa_");
    const memberCloud = render(
      <InsightsSettings hosted={{ session, team: 9068, admin: false, cloud }} feed={live} onSave={async () => {}} />,
    );
    expect(memberCloud).toContain("A team admin can change this.");
    expect(memberCloud).not.toContain("RunPod API key");
    expect(memberCloud).not.toContain("Check and save");
    expect(hostedSettings({ session, me, feed: live, couchUrl: "https://db.example", onSignOut: () => {} })).not.toContain("Cloud GPUs");
  });

  it("setup guide: scouting, tablets, team, cloud GPUs, done", () => {
    const session = new Session(new AuthClient("https://auth.example"), "rt", { onMe() {}, onExpired() {} });
    const me = { user: { id: "u_1", name: "Ada", email: "ada@example.com", logins: ["google" as const] }, team: { number: 9068, name: "Resonance", role: "admin" as const, db: "team-9068" }, request: null };
    const info = { online: true, gpus: ["default"], maxPods: 2, maxHours: 10 };
    const cloud = { info, keys: null, reloadKeys: () => {}, setKeys: () => {}, prices: null, pricesError: null };
    const fresh: ReportFeed = { ...empty, status: "live" };
    const at = (step?: string, c: typeof cloud | null = cloud, feed = fresh) =>
      render(<Setup session={session} me={me} feed={feed} step={step} siteUrl="https://scout.example/" cloud={c ?? undefined} onSaveMode={async () => {}} onSaveAiInsights={async () => {}} onDone={async () => {}} />);

    expect(setupSteps).toEqual(["scouting", "tablets", "people", "insights", "done"]);
    const first = at();
    for (const s of ["Set up FRC 9068 · Step 1 of 5", "How will you scout matches?", "People and AI", "AI does matches", "People only", "Finish later", "Continue"]) expect(first).toContain(s);
    expect(first).toContain('href="#/setup/tablets"');
    expect(first).not.toContain(">Back<");
    expect(at("nonsense")).toContain("How will you scout matches?");

    const tablets = at("tablets");
    for (const s of ["Step 2 of 5", "Get the tablets ready", "scout.example/app", "Use a tablet login", "team-9068-sync", "Create tablet login", "Back"]) expect(tablets).toContain(s);

    const people = at("people");
    for (const s of ["Bring in your team", "Invite teammates", "Email address", "Send invite", "https://scout.example/#/signup", "Join requests show up here"]) expect(people).toContain(s);

    const insights = at("insights");
    for (const text of ["Set up AI insights", "Our own computer", "RunPod", "Skip for now", "Enable AI insights"]) expect(insights).toContain(text);
    const gpus = at("gpus");
    for (const s of ["Prepare RunPod", "facebook/sam3", "RunPod API key", "Check and save", "Skip for now"]) expect(gpus).toContain(s);

    const done = at("done");
    for (const s of ["FRC 9068 is set up", "Match scouting", "People and AI", "Tablets", "No tablet login yet", "AI insights", "Finish setup in Settings", "Open the dashboard"]) expect(done).toContain(s);
    expect(done).toContain('href="docs/match-scouting/"');

    const peopleOnly: ReportFeed = { ...fresh, settings: { matchScouting: "people", updatedAt: NOW, updatedBy: "Ada", setupAt: null, setupBy: "" } };
    expect(at("insights", null, peopleOnly)).toContain("Our own computer");
    expect(at("done", null)).toContain("Step 5 of 5");

    // The Overview offers the guide to a new team until it's done or the team has reports.
    expect(needsSetup(fresh)).toBe(true);
    expect(needsSetup({ ...fresh, settings: { ...peopleOnly.settings!, setupAt: NOW } })).toBe(false);
    expect(needsSetup(live)).toBe(false);
    expect(needsSetup(loading)).toBe(false);
  });

  it("invite link: before sign-in, ready to join, already on a team", () => {
    const client = new AuthClient("https://auth.example");
    const session = new Session(client, "rt", { onMe() {}, onExpired() {} });
    const preview = { team: 9068, teamName: "Resonance", invitedBy: "Ada Lovelace", email: "bob@example.com", expiresAt: NOW + 7 * 86_400_000 };
    const noop = () => {};
    const page = (me: Me | null) =>
      render(<InvitePage client={client} token="rsi_x" session={me ? session : null} me={me} preview={preview} onSignIn={noop} onSignUp={noop} onSignOut={noop} />);
    const bob: Me = { user: { id: "u_2", name: "Bob", email: "bob@example.com", logins: ["google"] }, team: null, request: null };

    const out = page(null);
    for (const s of ["Join FRC 9068", "Ada Lovelace invited you", "FRC 9068 · Resonance", "bob@example.com", "Create account", "Sign in"]) expect(out).toContain(s);
    expect(out).not.toContain("Signed in as");
    const ready = page({ ...bob, request: { team: 254, name: "Cheesy", at: new Date(NOW).toISOString() } });
    for (const s of ["Join FRC 9068</button>", "You&#x27;ll join as a member.", "Your request to join FRC 254 is cancelled.", "Signed in as bob@example.com"]) expect(ready).toContain(s);
    expect(page({ ...bob, team: { number: 9068, name: "Resonance", role: "member", db: "team-9068" } })).toContain("You&#x27;re already on FRC 9068.");
    expect(page({ ...bob, team: { number: 254, name: "Cheesy", role: "admin", db: "team-254" } })).toContain("leave FRC 254 in Settings first");
    expect(render(<InvitePage client={client} token="rsi_x" session={null} me={null} onSignIn={noop} onSignUp={noop} onSignOut={noop} />)).toContain('aria-busy="true"');
  });

  it("shell, chart and command palette", () => {
    const shell = render(
      <Shell route={{ name: "teams" }} status="live" lastSync={NOW} now={NOW} team="9068" counts={{ teams: 12 }} onSearch={() => {}} onPresent={() => {}}>
        <p>body</p>
      </Shell>,
    );
    expect(shell).toContain("Resonance <span class=\"brand-name-sub\">Scouting</span>");
    expect(shell).toContain("Live<span class=\"c-muted\"> · FRC 9068</span>");
    expect(shell).toContain('href="#/scout"');
    expect(shell).toContain('aria-current="page"');
    expect(shell).toContain('href="docs/" target="_blank"');
    const aiShell = render(
      <Shell route={{ name: "teams" }} status="live" lastSync={NOW} now={NOW} aiOnly onSearch={() => {}} onPresent={() => {}}>
        <p>body</p>
      </Shell>,
    );
    expect(aiShell).not.toContain('href="#/scout"');
    for (const page of ["pit", "ai"]) expect(aiShell.split(`href="#/${page}"`)).toHaveLength(3); // sidebar and phone tab bar
    const palette = render(<CommandPalette open onClose={() => {}} teams={teams} matches={summarizeMatches(reports)} />);
    expect(palette).toContain(`Team ${leader}`);
    expect(palette).toContain('href="docs/"');
    for (const page of ["scout", "pit", "ai"]) expect(palette).toContain(`href="#/${page}"`);
    expect(render(<CommandPalette open={false} onClose={() => {}} teams={teams} matches={[]} />)).toBe("");
  });
});

describe("offline card", () => {
  it("says whether this device can scout offline, and how to get there", () => {
    expect(rts(<OfflineCard state="ready" hosted />)).toContain("once you&#x27;re back online");
    expect(rts(<OfflineCard state="ready" hosted={false} />)).toContain("by USB");
    const insecure = rts(<OfflineCard state="insecure" hosted={false} />);
    expect(insecure).toContain("Not at this address");
    expect(insecure).toContain("http://localhost");
    expect(rts(<OfflineCard state="unsupported" hosted />)).toContain("won&#x27;t open without a connection");
  });
});
