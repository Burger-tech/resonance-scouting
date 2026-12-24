import type { ComponentProps } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { demoAi, demoPlan } from "../lib/demo";
import { scopeFeed } from "../lib/events";
import { toTeamSettings } from "../lib/teamdocs";
import type { ReportFeed } from "../lib/useReports";
import { Events } from "./Events";

const NOW = 1_750_000_000_000;
const plan = demoPlan();
const [first, second] = plan.schedule!;
const team = demoAi(NOW)[0]!;

/** Parallax has done one robot in the first match, and nothing in the second. */
function coverage(mode: "ai" | "both", counted = true) {
  const ai = [{ ...team, event: plan.event, team: first!.teams[0]!, matches: [{ ...team.matches[0]!, match: first!.match, counted }] }];
  const raw = {
    status: "live",
    loaded: true,
    reports: [],
    pits: [],
    ai,
    aiMatches: [{ event: plan.event, match: second!.match }],
    aiInsights: [],
    gpus: [],
    plans: [plan],
    settings: toTeamSettings({ _id: "team-settings", activeEvent: plan.event, matchScouting: mode }),
  } as unknown as ReportFeed;
  const props = { raw, feed: scopeFeed(raw, plan.event), admin: true, practice: false, now: NOW, by: "", team: "", outbox: { pending: [] } };
  const html = renderToString(<Events {...(props as unknown as ComponentProps<typeof Events>)} />).replaceAll("<!-- -->", "");
  return { html, missing: html.match(/<td class="missing">/g)?.length ?? 0 };
}

describe("coverage", () => {
  it("doesn't call a robot missing while Parallax is still to do it, when only AI scouts", () => {
    const { html, missing } = coverage("ai");
    expect(missing).toBe(0);
    expect(html).toContain("Nothing missed in 2 played matches. Parallax has 11 robots still to do.");
    expect(html).toContain("Needs a look (0)");
  });
  it("still asks for a look at what the AI couldn't follow", () => {
    const { html, missing } = coverage("ai", false);
    expect(missing).toBe(1);
    expect(html).toContain("1 robot missed in 2 played matches.");
    expect(html).toContain("Needs a look (1)");
    // The match's other five wait their turn beside it.
    expect(html.match(/Awaiting AI/g)).toHaveLength(5);
    expect(html.match(/Missing/g)).toHaveLength(1);
  });
  it("counts robots without a person's report as missing when people scout too", () => {
    const { html, missing } = coverage("both");
    expect(missing).toBe(12);
    expect(html).toContain("12 robots missed in 2 played matches.");
    expect(html).toContain("Needs a look (2)");
    expect(html).not.toContain("still to do");
  });
});
