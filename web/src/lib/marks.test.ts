import { expect, it } from "vitest";
import type { PickEntry } from "./events";
import { addMark, loadMarks, markTried, MARKS_KEY, type Mark } from "./marks";
import { withTaken } from "./useReports";

const mark = (team: string, selected: boolean, was = !selected, id = team + selected) => ({ id, target: "db", event: "2026test", team, selected, was });

it("keeps one mark per team, the last one", () => {
  const marks = addMark(addMark([], mark("1", true)), mark("2", true));
  const again = addMark([{ ...marks[0]!, tried: true }, marks[1]!], mark("1", false));
  expect(again.map((m) => [m.team, m.selected])).toEqual([["2", true], ["1", false]]);
  // The same team in another event or database is another mark.
  expect(addMark(marks, { ...mark("1", true), event: "2026other" })).toHaveLength(3);
  expect(addMark(marks, { ...mark("1", true), target: "other" })).toHaveLength(3);
});

it("sends nothing for a mark undone before it went out, so it can't erase a teammate's", () => {
  const marks = addMark([], mark("1", true));
  expect(addMark(marks, mark("1", false))).toEqual([]);
  // Once sending has started the database may have it, so the undo has to follow.
  expect(addMark([{ ...marks[0]!, tried: true }], mark("1", false))).toEqual([{ ...mark("1", false), was: false, tried: true }]);
});

it("skips anything unreadable in storage", () => {
  const good: Mark = { ...mark("1", true), tried: false };
  const store = (text: string | null) => ({ getItem: (key: string) => (key === MARKS_KEY ? text : null), setItem: () => {} });
  expect(loadMarks(store(null))).toEqual([]);
  expect(loadMarks(store("{"))).toEqual([]);
  expect(loadMarks(store(JSON.stringify([good, { team: "2" }])))).toEqual([good]);
});

it("updates an older offline copy with the teams taken since, at that event only", () => {
  const copy: PickEntry[] = [
    { type: "pick", team: "1", event: "2026test", note: "Reliable" },
    { type: "pick", team: "2", event: "2026test", selected: true },
    { type: "pick", team: "3", event: "2025old", selected: true },
  ];
  const picks = withTaken(copy, "2026test", ["1", "3"])!;
  expect(picks[0]).toEqual({ type: "pick", team: "1", event: "2026test", note: "Reliable", selected: true });
  expect(picks.map((p) => [p.event, p.team, p.selected])).toEqual([
    ["2026test", "1", true],
    ["2026test", "2", false],
    ["2025old", "3", true],
    ["2026test", "3", true],
  ]);
  // Plans saved before this existed say nothing about it.
  expect(withTaken(copy, "2026test", undefined)).toBe(copy);
});

it("sends the undo when a mark is undone just as it goes out", () => {
  const going: Mark = { ...mark("1", true), tried: false };
  expect(markTried([], going)).toMatchObject([{ team: "1", selected: false, tried: true }]);
  expect(markTried([going], going)).toEqual([{ ...going, tried: true }]);
});
