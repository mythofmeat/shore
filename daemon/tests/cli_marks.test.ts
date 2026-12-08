import { afterEach, describe, expect, test } from "bun:test";

import type { Screen } from "../src/cli/drawing.ts";
import { marksText } from "../src/cli/marks.ts";
import { output, standIn, type Call, type StandIn } from "./support/cli_stand_in.ts";

const running: StandIn[] = [];
const PLAIN: Screen = { coloured: false, decorated: false, width: 80 };

afterEach(async () => {
  await Promise.all(running.splice(0).map((daemon) => daemon.stop()));
});

function answering(data: (call: Call) => unknown): StandIn {
  const daemon = standIn((call) => output(call, data(call)));
  running.push(daemon);
  return daemon;
}

function shown(text: string): string[] {
  return text.replace(/\n$/, "").split("\n").map((line) => line.split(/\s+/).filter((word) => word !== "").join(" ").replace(/─+$/, "").trimEnd());
}

function report(more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    last: "all", since: null, by: "model",
    rows: [
      { model: "claude-one", effort: "high", week: null, attempts: 40, regenerated: 5, liked: 2, disliked: 0 },
      { model: null, effort: null, week: null, attempts: 3, regenerated: 0, liked: 0, disliked: 1 },
    ],
    total: { attempts: 43, regenerated: 5, liked: 2, disliked: 1 },
    tags: [{ kind: "like", tag: "warm", count: 2 }, { kind: "dislike", tag: "too long by half", count: 3 }, { kind: "dislike", tag: "flat", count: 1 }],
    ...more,
  };
}

describe("shore marks", () => {
  test("draws a row for each model and effort with each count and its share of the attempts, a total, then the tags given with dislikes and with likes", () => {
    expect(shown(marksText(PLAIN, report()))).toEqual([
      "── marks · all",
      "MODEL EFFORT ATTEMPTS REGENERATED LIKED DISLIKED",
      "claude-one high 40 5 13% 2 5% —",
      "unknown — 3 — — 1 33%",
      "total 43 5 12% 2 5% 1 2%",
      "",
      "── dislike tags",
      "too long by half 3",
      "flat 1",
      "",
      "── like tags",
      "warm 2",
    ]);
    const lines = marksText(PLAIN, report()).split("\n");
    expect(lines.find((line) => line.includes("total"))?.indexOf("total"), "total goes under the models").toBe(lines.find((line) => line.includes("claude-one"))?.indexOf("claude-one"));
  });

  test("by week, a row for each week, and no tag section without tags", () => {
    const weeks = report({ last: "8w", by: "week", rows: [{ model: null, effort: null, week: "2026-11-09", attempts: 7, regenerated: 7, liked: 0, disliked: 0 }], total: { attempts: 7, regenerated: 7, liked: 0, disliked: 0 }, tags: [] });
    expect(shown(marksText(PLAIN, weeks))).toEqual([
      "── marks · 8w",
      "WEEK OF ATTEMPTS REGENERATED LIKED DISLIKED",
      "2026-11-09 7 7 100% — —",
      "total 7 7 100% — —",
    ]);
  });

  test("says so when no reply was recorded in the period", () => {
    expect(shown(marksText(PLAIN, report({ last: "today", rows: [], total: { attempts: 0, regenerated: 0, liked: 0, disliked: 0 }, tags: [] })))).toEqual([
      "── marks · today",
      "(no replies recorded in this period)",
    ]);
  });

  test("asks for the period, grouping and character given, and nothing else", async () => {
    const daemon = answering(() => report());
    const ran = await daemon.run(["marks"]);
    expect([ran.code, shown(ran.stdout)[0]]).toEqual([0, "── marks · all"]);
    expect((await daemon.run(["marks", "--by", "week", "--last", "2w"])).code).toBe(0);
    expect((await daemon.run(["-c", "ada", "marks", "--by", "model"])).code).toBe(0);
    expect(daemon.calls.map((call) => [call.name, call.body])).toEqual([
      ["mark_report", { last: null, character: null, by: null }],
      ["mark_report", { last: "2w", character: null, by: "week" }],
      ["mark_report", { last: null, character: "ada", by: "model" }],
    ]);
  });

  test("--json prints the report as the daemon sent it, and a grouping it doesn't know is refused before anything is asked", async () => {
    const daemon = answering(() => report());
    const ran = await daemon.run(["marks", "--json"]);
    expect([ran.code, JSON.parse(ran.stdout)]).toEqual([0, report()]);
    const refused = await daemon.run(["marks", "--by", "thread"]);
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain("invalid value 'thread' for '--by <GROUPING>'\n  [possible values: model, week]");
    expect(daemon.calls).toHaveLength(1);
  });
});
