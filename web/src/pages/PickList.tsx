/** Strategy's shared pick list, and the live view of it for alliance selection. */
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ColumnHelp } from "../components/columnHelp";
import { confirmAction } from "../components/confirm";
import { Icon } from "../components/icons";
import { InsightsCredit, insightsHint } from "../components/insights";
import { Card, Chip, EmptyStateCard, Filter, Meter, PrimaryButton, SecondaryButton, TextAction } from "../components/ui";
import { download } from "../lib/events";
import { formatOverall, type Overall } from "../lib/overall";
import type { Marks } from "../lib/marks";
import { GROUPS, groupOf, groupPatch, moveInOrder, type Group, type PickEdits } from "../lib/picks";
import { href } from "../lib/router";
import { formatEpa, type Epa } from "../lib/statbotics";
import { isFlagged, pluralize, reportComposite } from "../lib/stats";
import { aiOrderPatch, one, seenMatches, suggestedPicks, type Candidate } from "../lib/strategy";
import type { Standings } from "../lib/useOfficial";
import type { ReportFeed } from "../lib/useReports";
import { RobotPhoto } from "../components/photo";

interface PickProps {
  feed: ReportFeed;
  team: string;
  /** Everyone at the event, in the list's order. */
  ranked: Candidate[];
  overall: Map<string, Overall>;
  epa: Map<string, Epa> | null;
  standings: Standings | null;
  /** Undefined while the list is read-only. */
  edits?: PickEdits;
  /** Marks a team taken or puts it back. Works offline, when `edits` doesn't. */
  mark?: PickEdits["mark"];
}

/** The groups with their teams in order. You can't pick yourself, so your own team isn't in any. */
const grouped = (ranked: Candidate[], team: string) =>
  GROUPS.map((g) => ({ ...g, teams: ranked.filter((c) => c.team !== team && groupOf(c.pick) === g.group) }));

const CHOICES: [Group, string, string][] = [
  ["first", "1st", "First pick"],
  ["second", "2nd", "Second pick"],
  ["avoid", "No", "Don't pick"],
];

/** Puts a team in a group with one tap; tapping its group again takes it out. */
function GroupButtons({ team, group, onChange }: { team: string; group: Group; onChange?: (g: Group) => void }) {
  return (
    <span className="seg pick-groups" role="group" aria-label={"Pick " + team}>
      {CHOICES.map(([g, label, title]) => (
        <button key={g} type="button" className={g} title={title} aria-label={`${title}: ${team}`} aria-pressed={group === g} disabled={!onChange} onClick={() => onChange?.(group === g ? "undecided" : g)}>
          {label}
        </button>
      ))}
    </span>
  );
}

/* ---------- AI suggestions ---------- */

export function AiPickList({ feed, team, edits }: { feed: ReportFeed; team: string; edits?: PickEdits }) {
  const [saving, setSaving] = useState(false);
  const data = feed.aiInsights[0];
  const plan = feed.plan;
  if (!data?.ownTeam) return null;
  const picks = suggestedPicks(data, team);
  const entries = new Map(feed.picks?.map((p) => [p.team, p]));
  const drafted = (t: string) => !!entries.get(t)?.selected;
  const top = picks.filter((p) => !drafted(p.team)).slice(0, 3);
  async function apply() {
    if (!edits || !plan || !data || saving) return;
    if (plan.order.length && !(await confirmAction("Replace your team’s manual pick order with this list? Unlisted teams stay at the end. Groups, notes and taken marks won’t change.", { confirm: "Replace order" }))) return;
    setSaving(true);
    try {
      await edits.reorderEvent(aiOrderPatch(plan, data, team));
    } finally {
      setSaving(false);
    }
  }
  return (
    <details className="card flush strategy-settings">
      <summary>
        <Icon name="spark" size={18} />
        <span className="t-label-lg">AI pick list</span>
        <span className="t-body-sm c-muted">
          For team {data.ownTeam} · {top.length ? `Suggests ${top.map((p) => p.team).join(", ")}` : "No partners suggested yet"}
        </span>
      </summary>
      <div className="card-body stack" style={{ gap: 12 }}>
        {data.summary && <p>{data.summary}</p>}
        {data.notes.length > 0 && <p className="c-muted">{data.notes.join(" ")}</p>}
        {picks.length > 0 && (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Team</th>
                  <th>Best as</th>
                  <th>Why</th>
                  {edits && <th>Put in</th>}
                </tr>
              </thead>
              <tbody>
                {picks.map((p) => (
                  <tr key={p.team} className={drafted(p.team) ? "drafted" : ""}>
                    <td>{p.rank}</td>
                    <td>
                      <a className="team-num" href={href({ name: "teams", team: p.team })}>
                        {p.team}
                      </a>
                      {drafted(p.team) && " · Taken"}
                    </td>
                    <td>{p.role === "first" ? "First pick" : p.role === "second" ? "Second pick" : "Either"}</td>
                    <td style={{ overflowWrap: "anywhere", minWidth: 180 }}>{p.reason || "No reason supplied."}</td>
                    {edits && <td>{!drafted(p.team) && <GroupButtons team={p.team} group={groupOf(entries.get(p.team))} onChange={(g) => edits.patch(p.team, groupPatch(g))} />}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="toolbar">
          {picks.length === 0 ? null : edits && plan && !plan.archived && plan.event === data.event ? (
            <SecondaryButton onClick={() => void apply()} disabled={saving}>
              {saving ? "Saving…" : "Use this order"}
            </SecondaryButton>
          ) : (
            <span className="t-body-sm c-muted">{!plan ? "Set up an event to use this order." : "Read only"}</span>
          )}
          <InsightsCredit data={data} />
        </div>
      </div>
    </details>
  );
}

/** Why there are no AI suggestions, for the foot of the page. */
const aiMissing = (feed: ReportFeed) =>
  !feed.loaded || feed.aiInsights[0]?.ownTeam ? null : feed.aiInsights[0] ? "The agent doesn’t know your team number yet." : insightsHint(feed);

/* ---------- Dragging ---------- */

interface Drop {
  group: Group;
  /** The team it lands beside, or none for the end of the group. */
  anchor?: string;
  after: boolean;
}

/** Distance from the screen's edge, in px, where a drag starts scrolling: clear of the phone's bottom tabs. */
const EDGE = 120;

/**
 * Dragging by the handle, with pointer events: the browser's own drag and drop
 * doesn't work on touch screens, and this list is mostly used on tablets.
 * The `held` card follows the pointer, then glides to the team's row (`landing`).
 */
function useDrag(onDrop: (team: string, drop: Drop) => void) {
  const [drag, setDrag] = useState<{ team: string; drop?: Drop; landing?: boolean }>();
  const held = useRef<HTMLDivElement>(null);
  const live = useRef<{ team: string; pointer: number; x: number; y: number; drop?: Drop }>(undefined);
  const dropped = useRef(onDrop);
  useEffect(() => {
    dropped.current = onDrop;
  });

  const carrying = drag?.landing ? undefined : drag?.team;
  useEffect(() => {
    if (!carrying) return undefined;
    const follow = () => {
      if (held.current && live.current) held.current.style.transform = `translate(${live.current.x}px, ${live.current.y}px)`;
    };
    follow();
    // Runs every frame, not on each move: holding still at the edge has to keep scrolling.
    let frame = requestAnimationFrame(function step() {
      const d = live.current;
      if (!d) return;
      follow();
      const by = d.y < EDGE ? d.y - EDGE : d.y > window.innerHeight - EDGE ? d.y - window.innerHeight + EDGE : 0;
      if (by) window.scrollBy(0, by / 6);
      const el = document.elementFromPoint(d.x, d.y);
      const group = el?.closest<HTMLElement>("[data-group]")?.dataset.group as Group | undefined;
      const tr = el?.closest("tr");
      // An open row's details belong to that team, not to the group's heading.
      const row = (tr?.classList.contains("pick-details-row") ? tr.previousElementSibling : tr) as HTMLElement | null | undefined;
      let drop: Drop | undefined;
      if (group && row?.dataset.team) {
        const box = row.getBoundingClientRect();
        drop = { group, anchor: row.dataset.team, after: d.y > box.top + box.height / 2 };
      } else if (group) {
        // Over the group's heading: its first place, which beats scrolling past the whole group to reach its end.
        const first = el!.closest("[data-group]")!.querySelector<HTMLElement>("[data-team]")?.dataset.team;
        drop = { group, anchor: first, after: false };
      }
      if (JSON.stringify(drop) !== JSON.stringify(d.drop)) {
        d.drop = drop;
        setDrag({ team: d.team, drop });
      }
      frame = requestAnimationFrame(step);
    });
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && end(false);
    // On the window, not the handle: a live update can remove or move the row being dragged.
    const onPointer = (e: PointerEvent) => {
      if (e.pointerId !== live.current?.pointer) return;
      if (e.type === "pointermove") Object.assign(live.current, { x: e.clientX, y: e.clientY });
      else end(e.type === "pointerup");
    };
    const events = ["pointermove", "pointerup", "pointercancel"] as const;
    for (const name of events) window.addEventListener(name, onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(frame);
      for (const name of events) window.removeEventListener(name, onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [carrying]);

  // By now the row is in its new place, or still in its old one if the drag was called off.
  const landing = drag?.landing ? drag.team : undefined;
  useLayoutEffect(() => {
    if (!landing) return undefined;
    const card = held.current;
    const grip = card && document.querySelector(`.pick-row[data-team="${landing}"] .pick-grip`);
    if (!grip || !card.animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setDrag(undefined);
      return undefined;
    }
    const box = grip.getBoundingClientRect();
    const glide = card.animate({ transform: `translate(${box.left + box.width / 2}px, ${box.top + box.height / 2}px)` }, { duration: 180, easing: "ease-out", fill: "forwards" });
    glide.onfinish = () => setDrag(undefined);
    return () => glide.cancel();
  }, [landing]);

  function end(commit: boolean) {
    const d = live.current;
    if (!d) return;
    live.current = undefined;
    setDrag({ team: d.team, landing: true });
    if (commit && d.drop && d.drop.anchor !== d.team) dropped.current(d.team, d.drop);
  }

  return {
    drag,
    held,
    handle: (team: string) => ({
      onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        live.current = { team, pointer: e.pointerId, x: e.clientX, y: e.clientY };
        setDrag({ team });
      },
    }),
  };
}

/* ---------- The list ---------- */

const FILTERS: { label: string; test: (c: Candidate) => boolean }[] = [
  { label: "Favorites", test: (c) => !!c.pick?.favorite },
  { label: "No problems", test: (c) => c.games.length >= 3 && !c.issues },
  { label: "Strong auto", test: (c) => (c.stats?.avgAuto ?? 0) >= 4 },
  { label: "Strong teleop", test: (c) => (c.stats?.avgTeleop ?? 0) >= 4 },
  { label: "Plays defense", test: (c) => c.defense },
];

/** How much there is to go on, and whether anything went wrong. */
function Reliability({ c }: { c: Candidate }) {
  const seen = seenMatches(c);
  return (
    <>
      <div className={seen < 3 ? "c-warning" : "pick-seen-ok"}>
        {seen ? `${seen < 3 ? "Only " : ""}${pluralize(seen, "match", "matches")}` : "Not seen yet"}
        {!c.games.length && c.trackedCount > 0 && " (AI)"}
      </div>
      {c.issues > 0 && <div className="t-body-sm c-warning">Problems in {c.issues}</div>}
    </>
  );
}

/** What to know before deciding on a team, and the team's shared note. */
function Details({ c, edits, compared, onCompare }: { c: Candidate; edits?: PickEdits; compared: string[]; onCompare: (team: string) => void }) {
  const problems = c.notes.filter(isFlagged);
  const said = c.notes.filter((r) => r.text).slice(0, 3);
  const facts: [string, ReactNode][] = [
    ["Last 5 matches", c.games.slice(-5).map((g) => reportComposite(g)?.toFixed(1) ?? "—").join(" → ")],
    ["Defense", c.defended > 0 && `In ${c.defended} of ${pluralize(c.games.length, "match", "matches")}`],
    ["Drivetrain", c.pit?.drivetrain],
    ["Endgame", c.pit?.endgame],
    ["Scoring", c.pit?.scoring],
    ["Problems", problems.length > 0 && problems.slice(0, 4).map((r) => <div key={r.id} className="c-warning">Match {r.matchNumber}: {r.special}</div>)],
    ["Scouts said", said.length > 0 && said.map((r) => <div key={r.id}>Match {r.matchNumber}: {r.text}</div>)],
  ];
  const known = facts.filter(([, v]) => v);
  return (
    <div className="pick-details">
      <div className="stack" style={{ gap: 10 }}>
        <label className="pick-note">
          <span className="t-label">Our note</span>
          <textarea
            aria-label={"Notes " + c.team}
            key={c.pick?.note}
            rows={2}
            readOnly={!edits}
            placeholder={edits ? "Anything to remember when it's time to pick" : "No note"}
            defaultValue={c.pick?.note}
            onBlur={(e) => {
              if (e.target.value !== (c.pick?.note ?? "")) edits?.patch(c.team, { note: e.target.value });
            }}
          />
        </label>
        <div className="toolbar">
          <SecondaryButton small href={href({ name: "teams", team: c.team })}>
            Team page
          </SecondaryButton>
          {compared.includes(c.team) ? (
            <SecondaryButton small href={href({ name: "strategy", tab: "compare" })}>
              Open Compare ({compared.length})
            </SecondaryButton>
          ) : (
            <SecondaryButton small onClick={() => onCompare(c.team)}>
              Add to Compare
            </SecondaryButton>
          )}
        </div>
      </div>
      {known.length ? (
        <dl className="plan-facts">
          {known.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="t-body-sm c-muted">Nobody has scouted or visited this team yet.</p>
      )}
      {c.pit?.photo && <RobotPhoto src={c.pit.photo} alt={"Robot " + c.team} />}
    </div>
  );
}

export function PickList({
  feed,
  team,
  ranked,
  overall,
  epa,
  standings,
  edits,
  mark,
  tools,
  compared,
  onCompare,
}: PickProps & { tools: ReactNode; compared: string[]; onCompare: (team: string) => void }) {
  const [filters, setFilters] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState("");
  const { drag, held, handle } = useDrag((t, drop) => place(t, drop));
  const order = feed.plan?.order ?? [];
  const sorting = feed.plan ? edits : undefined;

  const groups = grouped(ranked, team);
  const others = groups.flatMap((g) => g.teams);
  const matching = (c: Candidate) => c.team.includes(query.trim()) && FILTERS.every((f) => !filters.includes(f.label) || f.test(c));
  const narrowed = !!query.trim() || filters.length > 0;
  const taken = others.filter((c) => c.pick?.selected && matching(c));
  const rated = others.some((c) => c.stats);
  const cycles = others.some((c) => c.cycles != null);
  const columns = 6 + (rated ? 2 : 0) + (cycles ? 1 : 0) + (epa ? 1 : 0) + (standings ? 1 : 0);

  function place(t: string, { group, anchor, after }: Drop) {
    if (!sorting) return;
    const from = others.find((c) => c.team === t);
    const to = groups.find((g) => g.group === group)!.teams.map((c) => c.team);
    if (!from) return;
    if (groupOf(from.pick) !== group) sorting.patch(t, groupPatch(group));
    sorting.reorder((saved) => moveInOrder(saved, to, t, anchor, after));
  }

  const exportCsv = () =>
    download("picks-" + (feed.event || "legacy"), [
      ["Group", "Place", "Team", "Overall", "Score", "EPA", "OPR", "Matches", "Auto", "Teleop", "Cycles", "Issues", "Defense", "Favorite", "Taken", "Notes"],
      ...groups.flatMap((g) =>
        g.teams.flatMap((c, i) =>
          !matching(c)
            ? []
            : [
                [
                  g.title,
                  i + 1,
                  c.team,
                  overall.get(c.team)?.score == null ? "" : Math.round(overall.get(c.team)!.score!),
                  c.score,
                  epa?.get(c.team)?.total ?? "",
                  standings?.get(c.team)?.opr?.opr ?? "",
                  c.games.length,
                  c.stats?.avgAuto,
                  c.stats?.avgTeleop,
                  c.cycles,
                  c.issues,
                  c.defense,
                  !!c.pick?.favorite,
                  !!c.pick?.selected,
                  c.pick?.note,
                ],
              ],
        ),
      ),
    ]);

  if (!others.length)
    return (
      <>
        <NoTeams />
        <AiHint feed={feed} />
      </>
    );

  const row = (g: (typeof groups)[number], c: Candidate, i: number, shown: Candidate[]) => {
    const target = drag?.drop?.group === g.group && drag.drop.anchor === c.team && drag.team !== c.team ? (drag.drop.after ? " drop-after" : " drop-before") : "";
    const at = shown.indexOf(c);
    const more = open === c.team;
    return (
      <Fragment key={c.team}>
        <tr data-team={c.team} className={`pick-row${drag?.team === c.team ? " dragging" : ""}${target}`}>
          <td className="pick-place">
            {sorting && (
              <button
                type="button"
                className="pick-grip"
                aria-label={`Move ${c.team}: drag, or use the up and down arrow keys`}
                title="Drag to move"
                {...handle(c.team)}
                onKeyDown={(e) => {
                  const by = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
                  const next = by && shown[at + by];
                  if (!by) return;
                  e.preventDefault();
                  if (next) place(c.team, { group: g.group, anchor: next.team, after: by > 0 });
                }}
              >
                <Icon name="grip" size={20} />
              </button>
            )}
            {sorting ? (
              <PlaceInput
                team={c.team}
                place={i + 1}
                max={g.teams.length}
                onMove={(to) => place(c.team, { group: g.group, anchor: g.teams[to - 1]!.team, after: to > i + 1 })}
              />
            ) : (
              <span className="tabular">{i + 1}</span>
            )}
          </td>
          <td className="pick-team">
            <div className="pick-team-line">
              {g.group !== "avoid" && (
                <button
                  type="button"
                  className="pick-star"
                  aria-label={"Favorite " + c.team}
                  title="Favorite"
                  disabled={!edits}
                  aria-pressed={!!c.pick?.favorite}
                  onClick={() => edits?.patch(c.team, { favorite: !c.pick?.favorite })}
                >
                  {c.pick?.favorite ? "★" : "☆"}
                </button>
              )}
              <a className="team-num" href={href({ name: "teams", team: c.team })}>
                {c.team}
              </a>
              {epa?.get(c.team)?.name && <span className="pick-name c-muted">{epa.get(c.team)!.name}</span>}
            </div>
            {c.pick?.note && <div className="pick-note-line t-body-sm">{c.pick.note}</div>}
          </td>
          <td className="pick-overall" data-label="Overall">
            <Meter value={overall.get(c.team)?.score ?? 0} max={100} label={formatOverall(overall.get(c.team))} />
          </td>
          {rated && <td className="num" data-label="Auto">{one(c.stats?.avgAuto)}</td>}
          {rated && <td className="num" data-label="Teleop">{one(c.stats?.avgTeleop)}</td>}
          {cycles && <td className="num" data-label="Cycles">{one(c.cycles)}</td>}
          {epa && <td className="num" data-label="EPA">{formatEpa(epa.get(c.team)?.total ?? null)}</td>}
          {standings && <td className="num" data-label="OPR">{formatEpa(standings.get(c.team)?.opr?.opr ?? null)}</td>}
          <td className="pick-seen">
            <Reliability c={c} />
          </td>
          <td className="pick-choose">
            <GroupButtons team={c.team} group={g.group} onChange={edits && ((to) => edits.patch(c.team, groupPatch(to)))} />
          </td>
          <td className="pick-more">
            <button type="button" className="icon-btn" aria-expanded={more} aria-label={`Notes and details for ${c.team}`} title="Notes and details" onClick={() => setOpen(more ? "" : c.team)}>
              <Icon name="expand" size={20} />
            </button>
          </td>
        </tr>
        {more && (
          <tr className="pick-details-row">
            <td colSpan={columns}>
              <Details c={c} edits={edits} compared={compared} onCompare={onCompare} />
            </td>
          </tr>
        )}
      </Fragment>
    );
  };

  return (
    <>
      <div className="pick-tools">
        {tools}
        <ColumnHelp
          items={[
            ["Place", sorting ? "Drag a team by its handle, or tap its place number and type where it should go in its group." : "Where the team sits in its group."],
            ["Overall", "0 to 100, against the rest of the event, from your scouts' ratings and the public EPA and OPR."],
            ...(rated ? ([["Auto and Teleop", "Your scouts' average ratings, out of 5."]] as [string, string][]) : []),
            ...(cycles ? ([["Cycles", "Teleop scoring trips per match, counted by Parallax."]] as [string, string][]) : []),
            ...(epa ? ([["EPA", "Statbotics: points this robot adds."]] as [string, string][]) : []),
            ...(standings ? ([["OPR", "The Blue Alliance: points this robot adds."]] as [string, string][]) : []),
            ["Seen", "How many of its matches were scouted or tracked, and how many had problems."],
            ["1st, 2nd, No", "Puts the team in First picks, Second picks or Don't pick, for everyone on your team. Tap it again to take the team out."],
          ]}
        />
      </div>
      <div className="toolbar pick-filters">
        <Filter value={query} onChange={setQuery} placeholder="Find a team" />
        <div className="pick-chips">
          {FILTERS.map((f) => (
            <Chip key={f.label} pressed={filters.includes(f.label)} onClick={() => setFilters(filters.includes(f.label) ? filters.filter((x) => x !== f.label) : [...filters, f.label])}>
              {f.label}
            </Chip>
          ))}
        </div>
      </div>
      <Card
        className="pick-card"
        title="Your team's list"
        subtitle={
          !edits
            ? mark
              ? "Read only without a connection. You can still mark taken teams under Alliance selection."
              : "Read only right now."
            : !feed.plan
              ? "Sort teams into groups. Set up an event to also put them in your own order."
              : order.length
                ? "Teams you placed by hand stay put. Everyone below them follows the ranking."
                : "Each group is in ranking order until you drag a team."
        }
        action={
          <>
            {sorting && order.length > 0 && (
              <SecondaryButton
                small
                onClick={async () => {
                  if (await confirmAction("Forget where your team placed teams by hand, and order each group by Overall again? Groups and notes stay. This changes the list for everyone.", { confirm: "Back to automatic" }))
                    sorting.reorder(() => []);
                }}
              >
                Back to automatic
              </SecondaryButton>
            )}
            <SecondaryButton small onClick={exportCsv} title="Download the teams shown here as a spreadsheet">
              Export CSV
            </SecondaryButton>
          </>
        }
      >
        <div className="table-wrap">
          <table className={`data pick-table${drag ? " sorting" : ""}`}>
            <thead>
              <tr>
                <th>Place</th>
                <th>Team</th>
                <th title="0 to 100, against the rest of the event">Overall</th>
                {rated && <th className="num" title="Your scouts' average, out of 5">Auto</th>}
                {rated && <th className="num" title="Your scouts' average, out of 5">Teleop</th>}
                {cycles && <th className="num" title="Teleop scoring trips per match, counted by Parallax">Cycles</th>}
                {epa && <th className="num" title="Statbotics: points this robot adds">EPA</th>}
                {standings && <th className="num" title="The Blue Alliance: points this robot adds">OPR</th>}
                <th>Seen</th>
                <th>Group</th>
                <th>
                  <span className="sr-only">Details</span>
                </th>
              </tr>
            </thead>
            {groups.map((g) => {
              const shown = g.teams.filter((c) => !c.pick?.selected && matching(c));
              const left = g.teams.filter((c) => !c.pick?.selected).length;
              return (
                <tbody key={g.group} data-group={g.group} className={`pick-group ${g.group}${drag?.drop?.group === g.group ? " over" : ""}`}>
                  <tr className="pick-group-head">
                    <th colSpan={columns} scope="rowgroup">
                      <span className="t-label-lg">{g.title}</span>
                      <span className="t-body-sm c-muted">{narrowed && shown.length !== left ? `${shown.length} of ${left}` : left}</span>
                    </th>
                  </tr>
                  {g.teams.map((c, i) => shown.includes(c) && row(g, c, i, shown))}
                  {!shown.length && (
                    <tr className="pick-empty">
                      <td colSpan={columns} className="c-muted">
                        {narrowed && left ? "No teams match." : g.teams.length ? "Every team here is taken." : edits ? g.empty : "None yet."}
                      </td>
                    </tr>
                  )}
                </tbody>
              );
            })}
          </table>
        </div>
        {taken.length > 0 && (
          <div className="pick-taken">
            <div className="t-label c-muted">Already taken · {taken.length}</div>
            <div className="toolbar">
              {taken.map((c) => (
                <span className="pick-gone" key={c.team}>
                  <a href={href({ name: "teams", team: c.team })}>{c.team}</a>
                  {mark && (
                    <button type="button" aria-label={"Put " + c.team + " back"} title="Put back on the list" onClick={() => mark(c.team, false)}>
                      <Icon name="close" size={14} />
                    </button>
                  )}
                </span>
              ))}
            </div>
          </div>
        )}
      </Card>
      {drag &&
        // On the body: the card's own container would move and clip it.
        createPortal(
          <div ref={held} className={`pick-held ${drag.drop?.group ?? groupOf(others.find((c) => c.team === drag.team)?.pick)}${drag.landing ? " landing" : ""}`} aria-hidden="true">
            <div className="pick-held-card">
              <Icon name="grip" size={20} />
              <span className="team-num">{drag.team}</span>
              {epa?.get(drag.team)?.name && <span className="pick-name c-muted">{epa.get(drag.team)!.name}</span>}
            </div>
          </div>,
          document.body,
        )}
      <AiHint feed={feed} />
    </>
  );
}

const NoTeams = () => (
  <EmptyStateCard title="No teams yet" body="Import an event's schedule, or scout a robot, and the teams show up here in order.">
    <PrimaryButton href="#/events">Set up an event</PrimaryButton>
  </EmptyStateCard>
);

function AiHint({ feed }: { feed: ReportFeed }) {
  const hint = aiMissing(feed);
  return hint && <p className="t-body-sm c-muted">AI pick suggestions: {hint}</p>;
}

/** The team's place in its group; tap it to type a new one, so a long move isn't a long drag. */
function PlaceInput({ team, place, max, onMove }: { team: string; place: number; max: number; onMove: (to: number) => void }) {
  const [editing, setEditing] = useState(false);
  if (!editing)
    return (
      <button type="button" className="pick-place-btn tabular" aria-label={`Place ${place}. Move ${team} to another place`} onClick={() => setEditing(true)}>
        {place}
      </button>
    );
  const commit = (value: string) => {
    setEditing(false);
    const to = Math.round(Number(value));
    if (to >= 1 && to <= max && to !== place) onMove(to);
  };
  return (
    <input
      className="pick-place-input"
      type="number"
      inputMode="numeric"
      min={1}
      max={max}
      defaultValue={place}
      aria-label={`New place for ${team}, 1 to ${max}`}
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => commit(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit(e.currentTarget.value);
        if (e.key === "Escape") setEditing(false);
      }}
    />
  );
}

/* ---------- Alliance selection ---------- */

/** Undecided teams listed before "Show all": by then you're picking from the top of your list. */
const UNDECIDED_SHOWN = 8;

/** Why taken marks haven't reached the rest of the team, if they haven't. */
export function MarksStatus({ queue, offline }: { queue: Marks; offline: boolean }) {
  if (!offline && !queue.error && !queue.unsaved) return null;
  return (
    <p className="draft-sync t-body-sm c-warning" role="status">
      {queue.waiting > 0 && <b>{pluralize(queue.waiting, "mark")} waiting to sync. </b>}
      {queue.unsaved
        ? "This browser's storage is full or blocked, so keep this page open until they have."
        : offline
          ? "No connection. Marks are kept on this device and sync by themselves once it's back. Teammates' marks won't show here until then."
          : queue.error}
    </p>
  );
}

export function Selection({
  team,
  ranked,
  overall,
  epa,
  standings,
  mark: save,
  offline,
  queue,
}: Omit<PickProps, "feed" | "edits"> & {
  /** The database can't be reached, so marks wait on this device. */
  offline: boolean;
  /** Marks on their way to the database. Practice has none. */
  queue?: Marks;
}) {
  const [entry, setEntry] = useState("");
  const [wrong, setWrong] = useState("");
  const [all, setAll] = useState(false);
  /** Marks made here, newest last, for Undo. */
  const [marks, setMarks] = useState<{ team: string; taken: boolean }[]>([]);
  const tapped = useRef(0);

  const groups = grouped(ranked, team);
  const others = groups.flatMap((g) => g.teams);
  if (!others.length) return <NoTeams />;
  const taken = others.filter((c) => c.pick?.selected);
  const open = groups.map((g) => ({ ...g, teams: g.teams.filter((c) => !c.pick?.selected) }));
  const avoid = open.find((g) => g.group === "avoid")!.teams;
  const wanted = open.filter((g) => g.group !== "avoid");
  const next = wanted.flatMap((g) => g.teams)[0];
  const last = marks.at(-1);

  function mark(t: string, on: boolean) {
    save?.(t, on);
    setMarks((m) => [...m, { team: t, taken: on }]);
    setEntry("");
    setWrong("");
  }
  function enter() {
    const t = entry.trim().replace(/^0+(?=\d)/, "");
    if (!t) return;
    const c = others.find((x) => x.team === t);
    if (!c) return setWrong(t === team ? "That's your own team." : `${t} isn't at this event.`);
    if (c.pick?.selected) return setWrong(`${t} is already marked taken.`);
    mark(t, true);
  }

  return (
    <>
      <Card className="draft-bar">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            enter();
          }}
        >
          <label className="draft-entry">
            <span className="t-label">Team just taken</span>
            <input
              inputMode="numeric"
              autoComplete="off"
              enterKeyHint="done"
              placeholder="Team number"
              value={entry}
              disabled={!save}
              onChange={(e) => {
                setEntry(e.target.value);
                setWrong("");
              }}
            />
          </label>
          <PrimaryButton type="submit" disabled={!save || !entry.trim()}>
            Mark taken
          </PrimaryButton>
        </form>
        <div className="draft-status" role="status">
          {!save ? (
            <span className="c-warning">Read only right now, so taken teams can't be marked.</span>
          ) : wrong ? (
            <span className="c-warning">{wrong}</span>
          ) : last ? (
            <>
              <span>
                <b>{last.team}</b> {last.taken ? "marked taken" : "put back"}
              </span>
              <TextAction
                onClick={() => {
                  save(last.team, !last.taken);
                  setMarks((m) => m.slice(0, -1));
                }}
              >
                Undo
              </TextAction>
            </>
          ) : (
            <span className="c-muted">Mark each team as it joins an alliance, captains too.</span>
          )}
        </div>
        <div className="draft-count">
          <b>{others.length - taken.length}</b> <span className="c-muted">left of {others.length}</span>
        </div>
        {queue && <MarksStatus queue={queue} offline={offline} />}
      </Card>
      <div className="draft-grid">
        <Card className="draft-list" title="Still available" subtitle="In your team's order. The best one left is at the top.">
          {wanted.map((g) => {
            if (!g.teams.length && g.group === "undecided") return null;
            const cut = g.group === "undecided" && !all ? g.teams.slice(0, UNDECIDED_SHOWN) : g.teams;
            return (
              <section key={g.group} className={`draft-group ${g.group}`} aria-label={g.title}>
                <h3 className="t-label-lg">
                  {g.title} <span className="t-body-sm c-muted">{g.teams.length}</span>
                </h3>
                {!g.teams.length && (
                  <p className="t-body-sm c-muted">{groups.find((x) => x.group === g.group)!.teams.length ? "All taken." : "None on your list."}</p>
                )}
                {cut.map((c) => {
                  const numbers = [
                    c.stats && `Auto ${one(c.stats.avgAuto)}`,
                    c.stats && `Teleop ${one(c.stats.avgTeleop)}`,
                    !c.stats && c.cycles != null && `${one(c.cycles)} cycles`,
                    epa?.get(c.team)?.total != null && `EPA ${formatEpa(epa.get(c.team)!.total)}`,
                    standings?.get(c.team)?.rank && `Seed ${standings.get(c.team)!.rank!.rank}`,
                  ].filter(Boolean);
                  return (
                    <div key={c.team} className={`draft-row${c === next ? " next" : ""}`}>
                      <div className="draft-main">
                        <div className="pick-team-line">
                          {c.pick?.favorite && (
                            <span className="draft-star" role="img" aria-label="Favorite">
                              ★
                            </span>
                          )}
                          <a className="team-num" href={href({ name: "teams", team: c.team })}>
                            {c.team}
                          </a>
                          {epa?.get(c.team)?.name && <span className="pick-name c-muted">{epa.get(c.team)!.name}</span>}
                        </div>
                        {c.pick?.note && <div className="draft-note">{c.pick.note}</div>}
                        <div className="t-body-sm c-muted">
                          {numbers.join(" · ")}
                          {c.issues > 0 && <span className="c-warning">{numbers.length ? " · " : ""}Problems in {c.issues}</span>}
                        </div>
                      </div>
                      <div className="draft-overall" title="Overall, 0 to 100">
                        {formatOverall(overall.get(c.team))}
                      </div>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        aria-label={"Mark " + c.team + " taken"}
                        disabled={!save}
                        onClick={(e) => {
                          // The next team slides under your finger, so a double tap would take it too.
                          if (e.timeStamp - tapped.current < 500) return;
                          tapped.current = e.timeStamp;
                          mark(c.team, true);
                        }}
                      >
                        Taken
                      </button>
                    </div>
                  );
                })}
                {cut.length < g.teams.length && (
                  <div className="draft-more">
                    <TextAction onClick={() => setAll(true)}>Show all {g.teams.length} undecided teams</TextAction>
                  </div>
                )}
              </section>
            );
          })}
          {avoid.length > 0 && (
            <section className="draft-group avoid" aria-label="Don't pick">
              <h3 className="t-label-lg">Don't pick</h3>
              <p>{avoid.map((c) => c.team).join(", ")}</p>
            </section>
          )}
        </Card>
        <Card className="draft-board" title="Every team" subtitle="Tap a team when it's taken. Tap again to put it back.">
          <div className="draft-tiles">
            {[...others]
              .sort((a, b) => +a.team - +b.team)
              .map((c) => (
                <button key={c.team} type="button" className={`draft-tile ${groupOf(c.pick)}`} aria-pressed={!!c.pick?.selected} disabled={!save} onClick={() => mark(c.team, !c.pick?.selected)}>
                  {c.team}
                </button>
              ))}
          </div>
          <div className="draft-legend t-body-sm c-muted">
            <span className="first">First pick</span>
            <span className="second">Second pick</span>
            <span className="avoid">Don't pick</span>
            {save && taken.length > 0 && (
              <TextAction
                onClick={async () => {
                  if (!(await confirmAction(`Put all ${taken.length} taken teams back on the list? This changes it for everyone.`, { confirm: "Put them back" }))) return;
                  for (const c of taken) save(c.team, false);
                  setMarks([]);
                }}
              >
                Clear all
              </TextAction>
            )}
          </div>
        </Card>
      </div>
    </>
  );
}
