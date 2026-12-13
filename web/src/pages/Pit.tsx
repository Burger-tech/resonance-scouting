import { Card, PageHeading, SectionHeading, StatusPill } from "../components/ui";

const plan = [
  ["Drivetrain", "Motor type, gearing, speed, and wheel layout."],
  ["Scoring", "What the robot can score, from where, and how reliably."],
  ["Autonomous", "Starting position, preferred path, and auto scoring."],
  ["Endgame", "Climb mechanism, height, and time required."],
] as const;

/** Mirrors the app's PitScouting screen, which is also still planned. */
export function Pit() {
  return (
    <div className="page narrow">
      <PageHeading
        title="Pit scouting"
        subtitle="Pit reports are staged for a later tablet build. Once tablets write them, they will show up here."
        trailing={<StatusPill text="Planned" color="var(--warning)" />}
      />
      <Card>
        <SectionHeading
          title="Planned pit report"
          subtitle={
            <>
              Tablets will sync pit reports into the same database with <code>"type": "pit"</code>.
            </>
          }
        />
        <div style={{ marginTop: 16 }}>
          {plan.map(([title, detail]) => (
            <div className="plan-row" key={title}>
              <span className="plan-bullet" />
              <div>
                <div className="t-title">{title}</div>
                <div className="t-body-sm c-muted">{detail}</div>
              </div>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
