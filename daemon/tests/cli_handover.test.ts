import { afterEach, describe, expect, test } from "bun:test";

import { output, standIn, type Call, type StandIn } from "./support/cli_stand_in.ts";

const running: StandIn[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((daemon) => daemon.stop()));
});

const segment = (handover: string | null) => ({ index: 2, first_message_at: null, last_message_at: null, compacted_at: "2026-12-14T10:00:00Z", turn_count: 2, excluded: false, label: null, note: null, memory_before: null, memory_after: null, handover });

function answering(handover: string | null, compacted = handover !== null): StandIn {
  const answer = (call: Call): unknown => {
    if (call.name === "log") return { messages: [], cursor: 0, next_before: 0, has_more_before: false, total_turns: 1, handover, segment: null, previous_segment: compacted ? segment(handover) : null, next_segment: null };
    if (call.body["action"] === "show") return { character: "ada", thread: "main", segment: segment(handover), messages: [] };
    return { character: "ada", thread: "main", action: "handover", index: call.body["index"] ?? 2, handover: call.body["value"] };
  };
  const daemon = standIn((call) => output(call, answer(call)));
  running.push(daemon);
  return daemon;
}

const sent = (daemon: StandIn): unknown[] => daemon.calls.map(({ name, body }) => [name, body]);

describe("shore handover", () => {
  test("prints what the thread opens with, or what a segment was closed with, and --json says which", async () => {
    const daemon = answering("The lamp is lit.");
    expect((await daemon.run(["handover"])).stdout).toBe("The lamp is lit.\n");
    expect((await daemon.run(["handover", "--segment", "2"])).stdout).toBe("The lamp is lit.\n");
    expect(JSON.parse((await daemon.run(["handover", "--json"])).stdout)).toEqual({ index: null, handover: "The lamp is lit." });
    expect(JSON.parse((await daemon.run(["handover", "-s", "2", "--json"])).stdout)).toEqual({ index: 2, handover: "The lamp is lit." });
    expect(sent(daemon)).toEqual([["log", { turns: 1 }], ["segments", { action: "show", index: 2 }], ["log", { turns: 1 }], ["segments", { action: "show", index: 2 }]]);
  });

  test("says why there is none: never compacted, compacted with none, or a segment without one", async () => {
    const failed = async (daemon: StandIn, ...more: string[]) => {
      const ran = await daemon.run(["handover", ...more], { inTerminal: true }, { EDITOR: "echo changed >" });
      return [ran.code, ran.stdout, ran.stderr];
    };
    expect(await failed(answering(null))).toEqual([1, "", "error: this thread hasn't been compacted, so it has no handover\n"]);
    expect(await failed(answering(null, true))).toEqual([1, "", "error: this thread opens with no handover\n"]);
    expect(await failed(answering(null), "-s", "2")).toEqual([1, "", "error: segment 2 has no handover\n"]);
    const never = answering(null);
    expect(await failed(never, "--edit")).toEqual([1, "", "error: this thread hasn't been compacted, so it has no handover\n"]);
    expect(sent(never)).toEqual([["log", { turns: 1 }]]);
    expect(JSON.parse((await answering(null).run(["handover", "--json"])).stdout)).toEqual({ index: null, handover: null });
  });

  test("--edit opens it in the editor and saves what changed, starts from nothing where there is none, and leaves it alone unchanged", async () => {
    const edits = async (daemon: StandIn, editor: string, ...more: string[]) => (await daemon.run(["handover", "--edit", ...more], { inTerminal: true }, { EDITOR: editor })).stdout;
    const lit = answering("The lamp is lit.");
    expect(await edits(lit, "sed -i s/lit/out/")).toBe("Saved the handover; it counts from the next message\n");
    expect(await edits(lit, "sed -i s/lit/out/", "--segment", "2")).toBe("Saved the handover\n");
    expect(await edits(lit, "true")).toBe("Left the handover as it was\n");
    expect(sent(lit)).toEqual([
      ["log", { turns: 1 }], ["segments", { action: "handover", value: "The lamp is out." }],
      ["segments", { action: "show", index: 2 }], ["segments", { action: "handover", value: "The lamp is out.", index: 2 }],
      ["log", { turns: 1 }],
    ]);
    const bare = answering(null, true);
    expect(await edits(bare, "echo It is dark. >")).toBe("Saved the handover; it counts from the next message\n");
    expect(sent(bare).at(-1)).toEqual(["segments", { action: "handover", value: "It is dark." }]);
  });

  test("--edit takes piped text without reading the old one, and refuses to save nothing; --clear removes it", async () => {
    const daemon = answering("The lamp is lit.");
    expect((await daemon.run(["handover", "--edit"], { input: "\n It is dark. \n" })).stdout).toBe("Saved the handover; it counts from the next message\n");
    const empty = await daemon.run(["handover", "--edit"], { input: " \n" });
    expect([empty.code, empty.stderr]).toEqual([1, "error: no text came in to save as the handover; --clear removes it\n"]);
    expect((await daemon.run(["handover", "--clear"])).stdout).toBe("Cleared the handover\n");
    expect(JSON.parse((await daemon.run(["handover", "--clear", "-s", "2", "--json"])).stdout)).toMatchObject({ index: 2, handover: null });
    expect(sent(daemon)).toEqual([["segments", { action: "handover", value: "It is dark." }], ["segments", { action: "handover", value: null }], ["segments", { action: "handover", value: null, index: 2 }]]);
    expect((await daemon.run(["handover", "--clear", "--edit"])).code).toBe(2);
  });

  test("of a thread that isn't there is refused, not shown for the one the daemon would use instead", async () => {
    const daemon = answering("The lamp is lit.");
    const ran = await daemon.run(["--thread", "attic", "handover"]);
    expect([ran.code, ran.stdout, daemon.calls]).toEqual([1, "", []]);
    expect(ran.stderr).toContain("attic");
  });
});
