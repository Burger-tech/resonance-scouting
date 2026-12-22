import { expect, it } from "vitest";
import { fillUntouched, summarizeAnswers } from "./answers";
import type { Question } from "./events";
import type { MatchReport } from "./types";

const report = (matchNumber: string, answers: Record<string, string>, timestamp = Number(matchNumber)) =>
  ({ id: "m-" + matchNumber, matchNumber, robotNumber: "7", scouterName: "Ana", scoutingTeam: "9068", autoPerformance: "3", pointScoring: "3", special: "", text: "", timestamp, answers }) as MatchReport;

const fields: Question[] = [
  { form: "match", kind: "counter", label: "Fuel" },
  { form: "match", kind: "check", label: "Climbed" },
  { form: "match", kind: "choice", label: "Start", options: ["Left", "Right"] },
  { form: "match", kind: "text", label: "Driver" },
  { form: "pit", kind: "text", label: "Battery count" },
];

it("counts yes and choices, keeps the latest text, and leaves numbers to the averages", () => {
  const rows = summarizeAnswers(
    [
      report("1", { Fuel: "4", Climbed: "Yes", Start: "Left", Driver: "calm" }),
      report("2", { Fuel: "8", Climbed: "No", Start: "Left" }),
      report("3", { Climbed: "Yes", Start: "Right", Driver: "aggressive", Old: "gone" }),
    ],
    fields,
  );
  expect(rows).toEqual([
    { label: "Climbed", value: "67%", detail: "yes in 2 of 3 matches" },
    { label: "Start", value: "Left", detail: "Left 2, Right 1" },
    { label: "Driver", value: "aggressive", detail: "latest of 2 matches, M3" },
  ]);
});

it("counts each match once when two scouts watched it", () => {
  const rows = summarizeAnswers(
    [report("1", { Climbed: "Yes" }), { ...report("1", { Climbed: "Yes" }), id: "m-1b" }, report("2", { Climbed: "No" })],
    fields,
  );
  expect(rows).toEqual([{ label: "Climbed", value: "50%", detail: "yes in 1 of 2 matches" }]);
  // A tie within a match goes to the latest report.
  const tie = summarizeAnswers([report("1", { Climbed: "Yes" }, 1), { ...report("1", { Climbed: "No" }, 2), id: "m-1b" }], fields);
  expect(tie[0]?.value).toBe("0%");
});

it("saves untouched counters and checkboxes as 0 and No", () => {
  expect(fillUntouched({ Start: "Left" }, fields)).toEqual({ Start: "Left", Fuel: "0", Climbed: "No" });
  expect(fillUntouched({ Fuel: "3", Climbed: "Yes" }, fields)).toEqual({ Fuel: "3", Climbed: "Yes" });
  expect(fillUntouched(undefined, undefined)).toBeUndefined();
});
