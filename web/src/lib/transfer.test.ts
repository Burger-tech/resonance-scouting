import { expect, it } from "vitest";
import { blankForm, buildDoc } from "./scout";
import { frames, LiveAssembly, tabletSetupCode } from "./transfer";

const event = "2026test";
const report = (id: string, notes = "") => ({
  ...buildDoc({ ...blankForm("Ana", "1"), robotNumber: "7", auto: 5, teleop: 2, text: notes }, "9068", 10, id),
  event,
});

it("collects several reports from a camera that reads codes in any order and repeats them", () => {
  const a = report("aaa", "notes".repeat(300));
  const b = report("bbb");
  const live = new LiveAssembly(event, "9068");
  const fa = frames(a);
  const fb = frames(b);
  expect(fa.length).toBeGreaterThan(1);
  const results = [fa[1]!, fb[0]!, fa[1]!, fa[0]!, ...fa.slice(2), fb[0]!].map((code) => live.add(code));
  const docs = results.flatMap((r) => (r && "doc" in r ? [r.doc._id] : []));
  expect(docs).toEqual([b._id, a._id]);
  // A sender that loops doesn't list a finished report twice.
  expect(results.at(-1)).toBeNull();
});

it("reports a rejected report once, with the reason", () => {
  const other = { ...report("ccc"), event: "2026else" };
  const live = new LiveAssembly(event, "9068");
  const result = live.add(frames(other)[0]!);
  expect(result).toMatchObject({ rejected: { id: other._id } });
  expect(result && "rejected" in result && result.rejected.reason).toContain("different event");
  expect(live.add(frames(other)[0]!)).toBeNull();
});

it("reads a discarded report again", () => {
  const b = report("bbb");
  const live = new LiveAssembly(event, "9068");
  expect(live.add(frames(b)[0]!)).toMatchObject({ doc: { _id: b._id } });
  expect(live.add(frames(b)[0]!)).toBeNull();
  live.forget([b._id]);
  expect(live.add(frames(b)[0]!)).toMatchObject({ doc: { _id: b._id } });
});

it("writes the tablet setup code the tablet reads", () => {
  expect(tabletSetupCode("team-9068-sync", "a:b")).toBe("RSTAB1:team-9068-sync:a:b");
});
