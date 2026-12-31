import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";

import { ROOT } from "../src/cli/commands.ts";
import { candidates } from "../src/cli/completion.ts";
import type { Screen } from "../src/cli/drawing.ts";
import { compactText, segmentRow, segmentsText } from "../src/cli/segments.ts";
import { span } from "../src/cli/transcript.ts";
import type { SegmentSummary } from "../src/protocol/operations.ts";
import { output, standIn, type Call, type StandIn } from "./support/cli_stand_in.ts";

const running: StandIn[] = [];
const PLAIN: Screen = { coloured: false, decorated: false, width: 80 };
const DRAWN: Screen = { coloured: false, decorated: true, width: 80 };

beforeEach(() => { setSystemTime(new Date("2026-12-15T12:00:00Z")); });

afterEach(async () => {
  setSystemTime();
  await Promise.all(running.splice(0).map((daemon) => daemon.stop()));
});

function answering(data: (call: Call) => unknown): StandIn {
  const daemon = standIn((call) => output(call, data(call)));
  running.push(daemon);
  return daemon;
}

function sent(daemon: StandIn): unknown[][] {
  return daemon.calls.map((call): unknown[] => [call.name, call.body]);
}

function segment(index: number, more: Partial<SegmentSummary> = {}): SegmentSummary {
  return {
    index, first_message_at: null, last_message_at: null, compacted_at: "2026-11-01T10:00:00Z",
    turn_count: 2, excluded: false, label: null, note: null, memory_before: null, memory_after: null, handover: null, ...more,
  };
}

function changed(label: string, skipped: boolean): Record<string, unknown> {
  return {
    character: "ada", thread: "main", action: "label", skipped,
    segment: segment(3, { first_message_at: "2026-11-01T08:00:00Z", last_message_at: "2026-11-01T09:00:00Z", turn_count: 4, label }),
  };
}

function listing(segments: readonly SegmentSummary[]): Record<string, unknown> {
  return { character: "ada", thread: "main", count: segments.length, segments };
}

function rotated(dry: boolean): Record<string, unknown> {
  return { status: "rotated", character: "ada", compacted_turns: 30, retained_turns: 8, dry_run: dry, memory_files_written: [] };
}

describe("segments set", () => {
  test("--auto-label asks the daemon to write the label, and shows the segment with it", async () => {
    const daemon = answering(() => changed("Lighting the lamp", false));
    const ran = await daemon.run(["segments", "set", "3", "--auto-label"]);
    expect(ran).toEqual({ code: 0, stdout: "  3  Lighting the lamp  Nov 1 08:00 – 09:00 · 4 turns\n", stderr: "" });
    expect(sent(daemon)).toEqual([["segments", { action: "label", index: 3, auto: true }]]);
  });

  test("--auto-label passes --replace and the model on", async () => {
    const daemon = answering(() => changed("Second thoughts", false));
    await daemon.run(["segments", "set", "3", "--auto-label", "--replace", "--model", "pinned"]);
    expect(sent(daemon)).toEqual([["segments", { action: "label", index: 3, auto: true, replace: true, model: "pinned" }]]);
  });

  test("a segment that already has a label is reported as skipped, and is not a failure", async () => {
    const daemon = answering(() => changed("By hand", true));
    expect(await daemon.run(["segments", "set", "3", "--auto-label"])).toEqual({ code: 0, stdout: "Segment 3 already has label \"By hand\"; pass --replace to overwrite\n", stderr: "" });
    const unlabelled = { ...changed("x", true), segment: segment(5) };
    expect(segmentsText(PLAIN, unlabelled as never)).toBe("Segment 5 already has label \"?\"; pass --replace to overwrite\n");
  });

  test("a skipped label is reported before the changes after it, and only the last change's segment is shown", async () => {
    const daemon = answering((call) => changed("By hand", call.body["auto"] === true));
    const ran = await daemon.run(["segments", "set", "3", "--auto-label", "--exclude"]);
    expect(ran).toEqual({ code: 0, stdout: "Segment 3 already has label \"By hand\"; pass --replace to overwrite\n  3  By hand  Nov 1 08:00 – 09:00 · 4 turns\n", stderr: "" });
    const labelled = answering(() => changed("New", false));
    expect((await labelled.run(["segments", "set", "3", "--auto-label", "--exclude"])).stdout).toBe("  3  New  Nov 1 08:00 – 09:00 · 4 turns\n");
    const json = await daemon.run(["segments", "set", "3", "--auto-label", "--exclude", "--json"]);
    expect(JSON.parse(json.stdout)).toEqual(changed("By hand", false));
  });

  test("each change sends its action and the segment's index, in turn", async () => {
    const daemon = answering(() => changed("x", false));
    for (const argv of [["segments", "set", "2", "--exclude"], ["segments", "set", "2", "--no-exclude"], ["segments", "set", "2", "--note", "keep this"], ["segments", "set", "2", "--no-note"], ["segments", "set", "3", "--label", "By hand"], ["segments", "set", "3", "--no-label"]]) {
      expect((await daemon.run(argv)).code).toBe(0);
    }
    expect(sent(daemon)).toEqual([
      ["segments", { action: "exclude", index: 2 }],
      ["segments", { action: "include", index: 2 }],
      ["segments", { action: "note", index: 2, value: "keep this" }],
      ["segments", { action: "note", index: 2, value: null }],
      ["segments", { action: "label", index: 3, value: "By hand" }],
      ["segments", { action: "label", index: 3, value: null }],
    ]);
    const all = answering(() => changed("x", false));
    await all.run(["segments", "set", "4", "--exclude", "--note", "n", "--label", "L"]);
    expect(sent(all)).toEqual([
      ["segments", { action: "label", index: 4, value: "L" }],
      ["segments", { action: "note", index: 4, value: "n" }],
      ["segments", { action: "exclude", index: 4 }],
    ]);
  });

  test("nothing to change is refused, as is --auto-label with a label, and --replace or --model without it", async () => {
    const daemon = answering(() => changed("x", false));
    expect(await daemon.run(["segments", "set", "3"])).toEqual({ code: 1, stdout: "", stderr: "error: no changes specified; see `shore segments set --help`\n" });
    for (const argv of [["segments", "set", "3", "--label", "By hand", "--auto-label"], ["segments", "set", "3", "--no-label", "--auto-label"], ["segments", "set", "3", "--replace"], ["segments", "set", "3", "--model", "pinned"], ["segments", "set", "3", "--exclude", "--no-exclude"], ["segments", "set", "3", "--note", "n", "--no-note"]]) {
      expect([argv, (await daemon.run(argv)).code]).toEqual([argv, 2]);
    }
    expect(daemon.calls).toEqual([]);
  });

  test("an index must be a whole number", async () => {
    const daemon = answering(() => changed("x", false));
    const ran = await daemon.run(["segments", "set", "two", "--exclude"]);
    expect(ran.code).toBe(2);
    expect(ran.stderr).toContain("invalid value 'two' for '<INDEX>'");
    expect(daemon.calls).toEqual([]);
  });
});

describe("segments find", () => {
  test("lists every copy of each message, and says when there is none", async () => {
    const daemon = answering(() => ({
      character: "ada",
      found: [
        { msg_id: "m_1", copies: [{ thread: "main", segment: 2, excluded: false }, { thread: "story", segment: 4, excluded: true }] },
        { msg_id: "m_22", copies: [{ thread: "main", segment: null, excluded: false }] },
        { msg_id: "m_3", copies: [] },
      ],
    }));
    const ran = await daemon.run(["segments", "find", "m_1", "m_22", "m_3"]);
    expect(sent(daemon)).toEqual([["segments", { action: "find", msg_ids: ["m_1", "m_22", "m_3"] }]]);
    expect(ran).toEqual({ code: 0, stdout: "m_1   main segment 2\n      story segment 4 (excluded)\nm_22  main (current context)\nm_3   not found\n", stderr: "" });
  });

  test("needs at least one message id", async () => {
    const daemon = answering(() => ({ character: "ada", found: [] }));
    expect((await daemon.run(["segments", "find"])).code).toBe(2);
    expect(daemon.calls).toEqual([]);
  });
});

describe("the segments listing", () => {
  test("each segment says how its memory moved", async () => {
    const daemon = answering(() => listing([
      segment(0, { memory_after: "a1", handover: null }),
      segment(1, { memory_before: "a1", memory_after: "b2", handover: null }),
      segment(2, { memory_before: "b2", memory_after: "b2", handover: null }),
      segment(3),
      segment(4, { memory_before: "c3" }),
    ]));
    const ran = await daemon.run(["segments"]);
    expect(sent(daemon)).toEqual([["segments", { action: "list" }]]);
    expect(ran.stdout).toBe([
      `── segments · main ${"─".repeat(61)}`,
      "  0  2 turns",
      "     memory: root..a1",
      "  1  2 turns",
      "     memory: a1..b2",
      "  2  2 turns",
      "     memory: unchanged b2",
      "  3  2 turns",
      "  4  2 turns",
      "",
    ].join("\n"));
  });

  test("segments are listed by how many turns they hold", async () => {
    const daemon = answering(() => listing([segment(0, { turn_count: 1 }), segment(1, { turn_count: 30, label: "the storm" })]));
    expect((await daemon.run(["segments"])).stdout).toBe(`── segments · main ${"─".repeat(61)}\n  0  1 turn\n  1  the storm  30 turns\n`);
  });

  test("a segment's time is one moment, a stretch of one day, or a run over days, with the year only when it isn't this one", () => {
    const now = new Date(2026, 11, 5, 12, 0);
    const at = (year: number, month: number, day: number, hour: number): Date => new Date(year, month, day, hour, 0);
    expect(span(at(2026, 10, 1, 8), at(2026, 10, 1, 8), now)).toBe("Nov 1 08:00");
    expect(span(at(2026, 10, 1, 8), at(2026, 10, 1, 9), now)).toBe("Nov 1 08:00 – 09:00");
    expect(span(at(2026, 10, 1, 8), at(2026, 10, 3, 9), now)).toBe("Nov 1 08:00 – Nov 3 09:00");
    expect(span(at(2025, 11, 31, 22), at(2026, 0, 1, 1), now)).toBe("Dec 31 2025 22:00 – Jan 1 01:00");
  });

  test("an excluded segment says so, and a note goes under it", () => {
    expect(segmentRow(segment(2, { last_message_at: "2026-11-01T09:00:00Z" }))).toBe("  2  2 turns\n");
    expect(segmentRow(segment(12345, { excluded: true, label: "the storm", note: "keep for later" }))).toBe("  12345  the storm  2 turns · excluded from search\n         keep for later\n");
  });

  test("with none, it says nothing is compacted yet", () => {
    expect(segmentsText(PLAIN, listing([]) as never)).toBe(`── segments · main ${"─".repeat(61)}\n  (no compacted segments)\n`);
  });

  test("--json prints what the daemon sent", async () => {
    const answer = listing([segment(0)]);
    const daemon = answering(() => answer);
    const ran = await daemon.run(["segments", "--json"]);
    expect([ran.code, JSON.parse(ran.stdout)]).toEqual([0, answer]);
  });
});

describe("a segment shown with its messages", () => {
  const MESSAGE = { id: "m_1", role: "user", content: "Light the lamp.", content_blocks: [], images: [], timestamp: "2026-11-01T08:00:00Z" };

  test("show prints the segment, then its messages as the log does", () => {
    const shown = { character: "ada", thread: "main", segment: segment(4), messages: [MESSAGE] };
    expect(segmentsText(PLAIN, shown as never)).toBe("  4  2 turns\n\nyou [08:00]:\nLight the lamp.\n\n");
    const drawn = segmentsText(DRAWN, shown as never);
    expect(drawn.startsWith("  4  2 turns\n\n")).toBe(true);
    expect(drawn).toContain("Light the lamp.");
    expect(drawn).not.toContain("you [08:00]:");
  });

  test("show leaves out reasoning and tool calls, as the log does by default", () => {
    const blocks = [{ type: "thinking", thinking: "Hmm, the lamp." }, { type: "text", text: "Lit." }, { type: "tool_use", id: "t_1", name: "read_notes", input: { path: "a.md" } }];
    const reply = { ...MESSAGE, role: "assistant", content: "Lit.", content_blocks: blocks };
    for (const screen of [PLAIN, DRAWN]) {
      const shown = segmentsText(screen, { character: "ada", thread: "main", segment: segment(4), messages: [reply] } as never);
      expect(shown).toContain("Lit.");
      expect(shown).not.toContain("Hmm, the lamp.");
      expect(shown).not.toContain("read_notes");
    }
  });

  test("show says when a segment kept no messages", () => {
    expect(segmentsText(PLAIN, { character: "ada", thread: "main", segment: segment(4), messages: [] })).toBe("  4  2 turns\n  (no messages)\n");
  });
});

describe("compact", () => {
  test("says what it archived and kept, in turns", async () => {
    const daemon = answering((call) => rotated(call.body["dry_run"] === true));
    expect((await daemon.run(["compact"])).stdout).toBe("Compacted 30 turns and kept last 8 turns\n");
    expect((await daemon.run(["compact", "0", "--dry-run"])).stdout).toBe("Would compact 30 turns and keep last 8 turns\n");
    expect(compactText(PLAIN, { ...rotated(false), retained_turns: 0 } as never)).toBe("Compacted 30 turns and kept 0 turns\n");
    expect(compactText(PLAIN, { ...rotated(false), retained_turns: 0, kept_unread: true } as never)).toBe("Compacted 30 turns and kept the unread reply\n");
    expect(compactText(PLAIN, { ...rotated(true), retained_turns: 0, kept_unread: true } as never)).toBe("Would compact 30 turns and keep the unread reply\n");
  });

  test("on a terminal says who is being waited for, and not for a dry run or without a handover, which ask nobody", async () => {
    const daemon = answering((call) => rotated(call.body["dry_run"] === true));
    const told = async (argv: string[], errTerminal: boolean) => (await daemon.run(argv, { errTerminal })).stderr;
    expect([await told(["compact"], true), await told(["compact"], false), await told(["compact", "--dry-run"], true), await told(["compact", "--no-handover"], true)]).toEqual(["Generating handover with ada...\n", "", "", ""]);
  });

  test("a changed handover reads as the handover it now is, and a cleared one as nothing", () => {
    const result = { character: "ada", thread: "main", action: "handover", index: 2 } as const;
    expect([segmentsText(PLAIN, { ...result, handover: "The lamp is lit." }), segmentsText(PLAIN, { ...result, handover: null })]).toEqual(["The lamp is lit.\n", ""]);
  });

  test("shows the handover it left, with how to change it", async () => {
    const daemon = answering(() => ({ ...rotated(false), handover: "The lamp is lit.\n\nMara will look at the door." }));
    expect((await daemon.run(["compact"])).stdout).toBe(`Compacted 30 turns and kept last 8 turns\n\n── handover ${"─".repeat(68)}\nThe lamp is lit.\n\nMara will look at the door.\n\n  Run \`shore handover --edit\` to edit\n`);
  });

  test("sends how many turns to keep, what the handover should focus on, whether to only look and that no handover is wanted, when given, and refuses a focus for no handover", async () => {
    const daemon = answering(() => rotated(false));
    for (const argv of [["compact"], ["compact", "0"], ["compact", "8", "--focus", "the lamp"], ["compact", "--dry-run"], ["compact", "--no-handover"], ["compact", "--no-handover", "--focus", "the lamp"]]) await daemon.run(argv);
    expect(sent(daemon)).toEqual([["compact", {}], ["compact", { keep_turns: 0 }], ["compact", { keep_turns: 8, focus: "the lamp" }], ["compact", { dry_run: true }], ["compact", { handover: false }]]);
  });

  test("--json prints what the daemon sent", async () => {
    const daemon = answering(() => rotated(true));
    const ran = await daemon.run(["compact", "--json"]);
    expect([ran.code, JSON.parse(ran.stdout)]).toEqual([0, rotated(true)]);
  });

  test("a thread that isn't served is refused before anything is asked", async () => {
    const daemon = answering(() => rotated(false));
    const segmentCommands = [["segments"], ["segments", "find", "m_1"], ["segments", "set", "1", "--exclude"]];
    for (const argv of [["compact"], ...segmentCommands].map((command) => ["--thread", "attic", ...command])) {
      const ran = await daemon.run(argv);
      expect(ran.code).toBe(1);
      expect(ran.stderr).toContain("attic");
    }
    expect(daemon.calls).toEqual([]);
  });
});

describe("completing segment command lines", () => {
  test("each index offers the segments, and --model the models", async () => {
    const offered = async (input: string): Promise<string[]> => {
      const parts = input.split(" ");
      const current = parts.pop() ?? "";
      return (await candidates(ROOT, parts.filter((word) => word !== ""), current, async (completes) => [{ value: completes }])).map((candidate) => candidate.value);
    };
    expect(await offered("segments ")).toEqual(["find", "set", "purge"]);
    expect(await offered("segments set ")).toEqual(["segments"]);
    expect(await offered("segments purge ")).toEqual(["segments"]);
    expect(await offered("segments set 3 --auto-label --model ")).toEqual(["models"]);
  });
});
