import type { ComponentProps } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { demoAi, demoPlan } from "../lib/demo";
import { scopeFeed } from "../lib/events";
import { toRecheck } from "../lib/rechecks";
import { toTeamSettings } from "../lib/teamdocs";
import type { ReportFeed } from "../lib/useReports";
import { Events } from "./Events";

const NOW = 1_750_000_000_000;
const plan = demoPlan();
const [first, second] = plan.schedule!;
const team = demoAi(NOW)[0]!;

/** Parallax has done one robot in the first match, and nothing in the second. */
function coverage(mode: "ai" | "both", counted = true, more: Partial<ReportFeed> = {}, props: object = { write: vi.fn() }) {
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
    ...more,
  } as unknown as ReportFeed;
  const all = { raw, feed: scopeFeed(raw, plan.event), admin: true, practice: false, now: NOW, by: "", team: "", outbox: { pending: [] }, ...props };
  const html = renderToString(<Events {...(all as unknown as ComponentProps<typeof Events>)} />).replaceAll("<!-- -->", "");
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
    // Nothing AI did badly, so nothing for it to do again.
    expect(html).not.toContain("check again");
  });
  it("leaves a robot that wasn't in the match off the list", () => {
    const row = (coverage: number) => ({ ...team.matches[0]!, match: first!.match, coverage, counted: coverage > 0.2 });
    const ai = (shares: number[]) => ({ ai: shares.map((c, i) => ({ ...team, event: plan.event, team: first!.teams[i]!, matches: [row(c)] })) }) as unknown as Partial<ReportFeed>;
    const { html, missing } = coverage("ai", true, ai([0, 0.8, 0.8, 0.8, 0.8, 0.8]));
    expect(missing).toBe(0);
    expect(html).toContain("Nothing missed in 2 played matches.");
    // The second match's six, not this robot.
    expect(html).toContain("Parallax has 6 robots still to do.");
    expect(html).toContain("it doesn&#x27;t seem to have played");
    expect(html).toContain(`${first!.teams[0]} in Q${first!.match}</a>`);
    expect(html).not.toContain("Have AI check");
    // One AI lost is still worth another look, and the other isn't counted with it.
    const both = coverage("ai", true, ai([0, 0.06, 0.8, 0.8, 0.8, 0.8]));
    expect(both.missing).toBe(1);
    expect(both.html).toContain("Probably didn&#x27;t play");
    expect(both.html.match(/Low tracking/g)).toHaveLength(1);
    expect(both.html).toContain(`Have AI check Q${first!.match} again`);
  });

  const match = first!.match;
  const again = (state?: string, at = NOW) => ({
    rechecks: [
      toRecheck({ type: "recheck", event: plan.event, matches: { [match]: { at: 5, by: "Ana" } } })!,
      ...(state ? [toRecheck({ type: "ai-recheck", event: plan.event, matches: { [match]: { asked: 5, state, at } } })!] : []),
    ],
  });
  it("offers to have AI check a match it did badly again, to admins", () => {
    const { html } = coverage("ai", false);
    expect(html).toContain(`Have AI check Q${match} again`);
    expect(html).toContain("No GPU is analysing this event now.");
    expect(coverage("ai", false, {}, { write: vi.fn(), admin: false }).html).not.toContain("Have AI check");
    expect(coverage("ai", false, {}, {}).html).not.toContain("Have AI check");
  });
  it("says where the second look is", () => {
    const waiting = coverage("ai", false, again()).html;
    expect(waiting).toContain("1 match is waiting.");
    expect(waiting).toContain("Cancel");
    expect(waiting).not.toContain("Have AI check");
    expect(coverage("ai", false, again("running")).html).toContain("AI is checking it again now.");
    expect(coverage("ai", false, again("done")).html).toContain("Its new numbers can take a few minutes");
    const later = coverage("ai", false, again("done", NOW - 600_000)).html;
    expect(later).toContain("AI checked it again 10m ago. Scout what&#x27;s missing by hand.");
    expect(later).toContain("Check once more");
    // Found this time: nothing left to look at.
    expect(coverage("ai", true, again("done")).html).not.toContain("checked it again");
  });
});
