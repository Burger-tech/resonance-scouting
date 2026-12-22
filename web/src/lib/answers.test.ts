import { expect, it } from "vitest";
import { summarizeAnswers } from "./answers";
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
