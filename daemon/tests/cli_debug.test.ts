import { afterEach, describe, expect, test } from "bun:test";

import { ROOT } from "../src/cli/commands.ts";
import { candidates, daemonLookup } from "../src/cli/completion.ts";
import { keepaliveText, pingText, runToolText, sessionText, wakeNowText } from "../src/cli/debug.ts";
import type { Screen } from "../src/cli/drawing.ts";
import type { KeepaliveActivation, RunToolResult } from "../src/protocol/operations.ts";
import { captured } from "./support/cli.ts";
import { output, standIn, type Call, type StandIn } from "./support/cli_stand_in.ts";

const running: StandIn[] = [];
const PLAIN: Screen = { coloured: false, decorated: false, width: 60 };
const COLOURED: Screen = { coloured: true, decorated: true, width: 60 };
const ESC = String.fromCharCode(27);
const TONES = { muted: 8, heading: 15, active: 14, good: 10, warn: 11, bad: 9, thinking: 13 } as const;

afterEach(async () => {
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

function toned(tone: keyof typeof TONES, text: string): string {
  return `${ESC}[38;5;${String(TONES[tone])}m${text}${ESC}[0m`;
}

function shown(text: string): string[] {
  return text.replace(/\n$/, "").split("\n").map((line) => line.split(/\s+/).filter((word) => word !== "").join(" ").replace(/─+$/, "").trimEnd());
}

function lines(text: string): string[] {
  return shown(text).filter((line) => line !== "");
}

function report(more: Record<string, unknown> = {}): RunToolResult {
  return {
    tool: "read", character: "ada", kind: "builtin", enabled: true, input: { path: "notes.md" }, ok: true, rejected: false,
    duration_ms: 3, output: "the lamp", truncated: false, result_chars: 8, raw: null, calls: [], ...more,
  };
}

function definition(more: Record<string, unknown> = {}): RunToolResult {
  return { mode: "tool_definition", tool: "read", kind: "builtin", enabled: true, description: "Read a file.", input_schema: { type: "object" }, ...more };
}

const SEARCH = definition({
  tool: "search",
  input_schema: {
    required: ["query"],
    properties: {
      limit: { type: "integer", description: "How many" },
      mode: { type: "string", enum: ["hybrid", "lexical"], description: "Which index\nand more" },
      query: { type: "string", description: "What to find" },
      raw: { type: "boolean" },
    },
  },
});

describe("waking, dormancy and triggers by hand", () => {
  test("starting a wake says so and passes on the daemon's warning", async () => {
    const daemon = answering(() => ({ status: "queued", character: "ada" }));
    expect(lines((await daemon.run(["debug", "wake_now"])).stdout)).toEqual(["Started a wake for ada."]);
    expect(sent(daemon)).toEqual([["wake_now", {}]]);
    const warning = { status: "queued", character: "ada", warning: "ada is dormant, so the wake waits." } as const;
    expect(lines(wakeNowText(PLAIN, warning))).toEqual(["Started a wake for ada.", "ada is dormant, so the wake waits."]);
    expect(wakeNowText(COLOURED, warning)).toContain(toned("warn", "ada is dormant, so the wake waits."));
  });

  test("making a character dormant or awake says which it now is", async () => {
    const daemon = answering((call) => ({ status: call.name === "set_dormant" ? "dormant" : "active", character: "ada" }));
    expect(lines((await daemon.run(["debug", "set_dormant"])).stdout)).toEqual(["ada is now dormant."]);
    expect(lines((await daemon.run(["debug", "set_active"])).stdout)).toEqual(["ada is now active."]);
    expect(sent(daemon)).toEqual([["set_dormant", {}], ["set_active", {}]]);
  });

  test("each subcommand sends its operation, by its name or its old one", async () => {
    const daemon = answering((call) => {
      if (call.name === "keepalive_ping_now") return { status: "skipped", character: "ada", reason: "no request" };
      if (call.name === "session_activate") return { character: "ada", registered: true, triggers: "Active", keepalive: { status: "off" } };
      return { status: "active", character: "ada" };
    });
    const argvs = [["wake-now"], ["set-dormant"], ["set-awake"], ["keepalive-ping"], ["keepalive_ping_now"], ["start-triggers"], ["session_activate"]];
    for (const argv of argvs) expect((await daemon.run(["debug", ...argv])).code).toBe(0);
    expect(daemon.calls.map((call) => call.name)).toEqual(["wake_now", "set_dormant", "set_active", "keepalive_ping_now", "keepalive_ping_now", "session_activate", "session_activate"]);
  });

  test("starting triggers shows the keepalive and the state of the triggers", async () => {
    const daemon = answering(() => ({
      character: "ada", registered: true, triggers: "Active",
      keepalive: { status: "resumed", interval_secs: 270, next_ping_at: "2026-11-12T00:04:00Z", seconds_until_ping: 240 },
    }));
    expect(lines((await daemon.run(["debug", "session_activate"])).stdout)).toEqual(["Activated ada.", "Keepalive: already warm; next ping in 4m", "Triggers: active"]);
    expect(lines(sessionText({ character: "ada", registered: false, triggers: "Dormant", keepalive: { status: "off" } }))).toEqual([
      "ada was already active.",
      "Keepalive: off — this character's model sets cache_keepalive = off",
      "Triggers: dormant",
    ]);
    expect(lines(sessionText({ character: "ada", registered: false, triggers: null, keepalive: { status: "off" } })).at(-1)).toBe("Triggers: no state (registration failed)");
  });

  test("starting triggers says what priming the cache cost and when the next ping is", () => {
    const scheduled = { interval_secs: 270, next_ping_at: "later" };
    const primed = (written: number, seconds: number): KeepaliveActivation => ({ status: "primed", input_tokens: 1, cache_read_tokens: 3000, cache_creation_tokens: written, wrote_cache: written > 0, ...scheduled, seconds_until_ping: seconds });
    const resumed = (seconds: number): KeepaliveActivation => ({ status: "resumed", ...scheduled, seconds_until_ping: seconds });
    expect(keepaliveText(primed(4000, 240))).toBe("primed — wrote 4000 cache tokens; next ping in 4m");
    expect(keepaliveText(primed(0, 3660))).toBe("primed — read 3000 cache tokens, no write; next ping in 1h 1m");
    expect(keepaliveText(primed(1, 60))).toBe("primed — wrote 1 cache tokens; next ping in 1m");
    expect([90_061, 5, 0, -125].map((seconds) => keepaliveText(resumed(seconds)))).toEqual([
      "already warm; next ping in 1d 1h", "already warm; next ping in 5s", "already warm; next ping in 0s", "already warm; next ping in -2m",
    ]);
    expect(keepaliveText({ status: "unavailable", detail: "no cached request" })).toBe("not armed — no cached request");
    expect(keepaliveText({ status: "skipped", detail: "model is local" })).toBe("not armed — model is local");
    expect(keepaliveText({ status: "failed", detail: "overloaded" })).toBe("priming call failed — overloaded");
  });

  test("a keepalive ping says whether it read the cache and where it was sent from", async () => {
    const warm = { status: "warm", character: "ada", source: "cached_last_request", input_tokens: 12, cache_read_tokens: 5000, cache_creation_tokens: 0, note: "the next ping is in 4m" } as const;
    const daemon = answering(() => warm);
    expect(lines((await daemon.run(["debug", "keepalive-ping"])).stdout)).toEqual(["Ping for ada: warm — read 5000 cached tokens.", "Sent from: cached_last_request", "the next ping is in 4m"]);
    expect(sent(daemon)).toEqual([["keepalive_ping_now", {}]]);
    expect(lines(pingText({ ...warm, status: "cold", source: "rebuilt_from_disk", cache_creation_tokens: 4100 }))).toEqual([
      "Ping for ada: COLD — read nothing, wrote 4100 cache tokens.", "Sent from: rebuilt_from_disk", "the next ping is in 4m",
    ]);
    expect(pingText({ status: "skipped", character: "ada", reason: "no request yet" })).toBe("Ping for ada: skipped.\n");
  });

  test("debug on its own lists what it can do, without asking the daemon", async () => {
    const daemon = answering(() => ({}));
    expect(lines((await daemon.run(["debug"])).stdout)).toEqual([
      "── debug",
      "make the daemon do something now, out of band",
      "debug wake-now start a wake now",
      "debug set-dormant make the character dormant",
      "debug set-awake make the character awake again",
      "debug keepalive-ping send a cache keepalive ping now",
      "debug start-triggers start triggers and keepalive without a message",
      "debug tool <name> run one tool by hand",
      "debug subagent <name> ask one subagent directly",
    ]);
    expect(daemon.calls).toEqual([]);
  });
});

describe("running a tool by hand", () => {
  test("shows how it went and what it returned", async () => {
    const daemon = answering(() => report());
    expect(lines((await daemon.run(["debug", "tool", "read", "path=notes.md"])).stdout)).toEqual(["── read", "ok in 3ms • 8 chars", "the lamp"]);
    expect(sent(daemon)).toEqual([["run_tool", { tool: "read", input: {}, pairs: { path: "notes.md" }, raw: false, describe: false }]]);
  });

  test("--input carries nested values, key=value pairs override it, and --raw and --describe are passed on", async () => {
    const daemon = answering(() => report());
    await daemon.run(["debug", "tool", "read", "--input", "{\"path\": \"a.md\", \"lines\": [1, 2]}", "path=b.md", "mode=x=y", "mode=z"]);
    await daemon.run(["debug", "tool", "read", "--raw", "--describe"]);
    expect(sent(daemon).map(([, args]) => args)).toEqual([
      { tool: "read", input: { path: "a.md", lines: [1, 2] }, pairs: { path: "b.md", mode: "z" }, raw: false, describe: false },
      { tool: "read", input: {}, pairs: {}, raw: true, describe: true },
    ]);
  });

  test("an argument must be key=value with a name, and --input must be a JSON object", async () => {
    const daemon = answering(() => report());
    const refused = async (...argv: string[]): Promise<string> => {
      const ran = await daemon.run(["debug", "tool", "read", ...argv]);
      expect(ran.code).toBe(2);
      return ran.stderr;
    };
    expect(await refused("oops")).toContain("expected key=value, got 'oops' — pass nested payloads with --input '{...}'");
    expect(await refused("=x")).toContain("'=x' has no argument name before the '='");
    expect(await refused("--input", "[1, 2]")).toContain("must be a JSON object, e.g. '{\"path\":\"notes.md\"}'");
    const broken = "{\"path\":";
    const problem = ((): string => {
      try {
        JSON.parse(broken);
        return "";
      } catch (error) {
        return error instanceof Error ? error.message : "";
      }
    })();
    expect(await refused("--input", broken)).toContain(`not valid JSON: ${problem}\n`);
    expect(await refused("--input", "7")).toContain("must be a JSON object");
    expect(daemon.calls).toEqual([]);
  });

  test("says how it went, what was held back, and what it called", () => {
    const run = report({
      tool: "search", kind: "mcp", ok: false, duration_ms: 1500, result_chars: 12, rejected: true, truncated: true, output: "hello", raw: null, enabled: false,
      calls: [
        { tool: "read", subagent: "librarian", ok: true, input: "path=a", output: "line1\nline2" },
        { tool: "bash", subagent: null, ok: false, input: "ls", output: "" },
      ],
    });
    expect(shown(runToolText(PLAIN, run))).toEqual([
      "── search (mcp)",
      "failed in 1.5s • 12 chars",
      "refused before dispatch — nothing ran, nothing changed",
      "truncated — the model would see 5 of 12 chars (--raw for the rest)",
      "not on this character's tool surface — it ran here, but the model cannot call it (`shore tools`)",
      "",
      "── nested calls (2)",
      "• read (ask_librarian)",
      "path=a",
      "→ line1",
      "→ line2",
      "• bash",
      "ls",
      "",
      "hello",
    ]);
    expect(shown(runToolText(PLAIN, report({ duration_ms: 3, result_chars: 9, truncated: true, output: "", raw: "full text" })))).toEqual([
      "── read", "ok in 3ms • 9 chars", "truncated — the model would see 0 of 9 chars (--raw shown below)", "", "full text",
    ]);
    expect(shown(runToolText(PLAIN, report({ result_chars: 0, output: "" })))).toEqual(["── read", "ok in 3ms • 0 chars", "", "(the tool returned nothing)"]);
    expect(runToolText(PLAIN, report({ output: "one\ntwo" })).endsWith("\n\n  one\n  two\n")).toBe(true);
    const single = shown(runToolText(PLAIN, report({ calls: [{ tool: "grep", subagent: null, ok: true, input: "x", output: "y" }] })));
    expect(single.slice(2, 8)).toEqual(["", "── nested calls (1)", "• grep", "x", "→ y", ""]);
  });

  test("a result that is JSON is laid out, a subagent says so, and a duration that is not whole shows as 0ms", () => {
    expect(shown(runToolText(PLAIN, report({ kind: "subagent", tool: "ask_librarian", output: "{\"hits\":2}\n", duration_ms: 2.5 })))).toEqual(["── ask_librarian (subagent)", "ok in 0ms • 8 chars", "", "hits: 2"]);
  });

  test("how it went, and each nested call, has its own tone", () => {
    const calls = [{ tool: "read", subagent: "librarian", ok: true, input: "path=a", output: "" }, { tool: "bash", subagent: null, ok: false, input: "ls", output: "" }];
    const failed = runToolText(COLOURED, report({ ok: false, calls }));
    expect(failed).toContain(toned("bad", "  failed"));
    expect(failed).toContain(`${toned("good", "  • ")}${toned("active", "read")}`);
    expect(failed).toContain(`${toned("bad", "  • ")}${toned("active", "bash")}`);
    expect(failed).toContain(toned("muted", "  (ask_librarian)"));
    expect(failed).toContain(toned("muted", "  in 3ms  •  8 chars"));
    expect(runToolText(COLOURED, report())).toContain(toned("good", "  ok"));
  });

  test("--describe shows whether the character has the tool, its description and its schema", async () => {
    const shownFor = (more: Record<string, unknown>): string[] => shown(runToolText(PLAIN, definition({ description: "Read a file.\n\nGive it a path.", ...more })));
    expect(shownFor({ enabled: false })).toEqual([
      "── read (builtin)",
      "(not enabled for this character — it is not on the wire)",
      "",
      "Read a file.",
      "",
      "Give it a path.",
      "",
      "── input schema",
      "{",
      "\"type\": \"object\"",
      "}",
    ]);
    expect(shownFor({})[1]).toBe("Read a file.");
    expect(shownFor({ description: "" }).slice(1, 3)).toEqual(["(no description)", ""]);
    expect(shownFor({ description: `${"word ".repeat(15)}end` }).slice(1, 3)).toEqual(["word ".repeat(11).trimEnd(), "word word word word end"]);
    expect(shownFor({ description: `${"word ".repeat(11)}a` }).slice(1, 3)).toEqual([`${"word ".repeat(11)}a`, ""]);
    const described = runToolText(PLAIN, definition({ enabled: true }));
    expect(described).toContain("─\n  Read a file.\n\n── input schema ");
    expect(described.endsWith("─\n  {\n    \"type\": \"object\"\n  }\n")).toBe(true);
    const daemon = answering(() => definition());
    const ran = lines((await daemon.run(["debug", "tool", "read", "--describe"])).stdout);
    expect(ran).toEqual(["── read (builtin)", "Read a file.", "── input schema", "{", "\"type\": \"object\"", "}"]);
  });

  test("--json prints what the daemon sent, for a tool and a subagent", async () => {
    const daemon = answering(() => report());
    for (const argv of [["tool", "read", "--json"], ["subagent", "librarian", "hi", "--json"]]) {
      const ran = await daemon.run(["debug", ...argv]);
      expect(JSON.parse(ran.stdout)).toEqual(report());
    }
  });
});

describe("asking a subagent directly", () => {
  test("sends the words as one query to its ask_ tool", async () => {
    const daemon = answering(() => report({ tool: "ask_librarian", kind: "subagent" }));
    expect(lines((await daemon.run(["debug", "subagent", "librarian", "what", "did", "we", "decide"])).stdout)[0]).toBe("── ask_librarian (subagent)");
    await daemon.run(["debug", "subagent", "librarian", "again", "--raw"]);
    expect(sent(daemon).map(([, args]) => args)).toEqual([
      { tool: "ask_librarian", input: { query: "what did we decide" }, pairs: {}, raw: false },
      { tool: "ask_librarian", input: { query: "again" }, pairs: {}, raw: true },
    ]);
  });

  test("needs a query", async () => {
    const daemon = answering(() => report());
    expect((await daemon.run(["debug", "subagent", "librarian"])).code).toBe(2);
    expect(daemon.calls).toEqual([]);
  });
});

describe("completing debug command lines", () => {
  const ACCESS = {
    tools: [{ tool: "read", main: true, subagents: [] }, { tool: "bash", main: true, subagents: [] }, { tool: "grep", main: false, subagents: ["memory"] }],
    subagents: [{ name: "music", enabled: true, tools: [], model: null }, { name: "memory", enabled: true, tools: ["grep"], model: "haiku" }],
    mcp: ["mcp__notes__find", "read"],
    warnings: [],
  };

  test("offers every tool, the ask_ tool of each subagent, and each subagent by name", async () => {
    const daemon = answering(() => ACCESS);
    const offered = async (words: string[]): Promise<string[]> => (await candidates(ROOT, words, "", daemonLookup(captured(daemon.env)))).map((candidate) => candidate.value);
    expect(await offered(["debug", "tool"])).toEqual(["ask_memory", "ask_music", "bash", "grep", "mcp__notes__find", "read"]);
    expect(await offered(["debug", "subagent"])).toEqual(["music", "memory"]);
  });

  test("tool arguments lead with the required ones and drop those already given", async () => {
    const daemon = answering(() => SEARCH);
    const lookup = daemonLookup(captured(daemon.env));
    const offered = async (input: string): Promise<string[]> => {
      const parts = input.split(" ");
      const current = parts.pop() ?? "";
      return (await candidates(ROOT, parts, current, lookup)).map((candidate) => candidate.value);
    };
    expect(await offered("debug tool search ")).toEqual(["query=", "limit=", "mode=hybrid", "mode=lexical", "raw=true", "raw=false"]);
    expect(await offered("debug tool search query=cache ")).toEqual(["limit=", "mode=hybrid", "mode=lexical", "raw=true", "raw=false"]);
    expect(await offered("debug tool search query=cache limit=3 mode=")).toEqual(["mode=hybrid", "mode=lexical"]);
    expect(sent(daemon)).toEqual([0, 1, 2].map(() => ["run_tool", { tool: "search", describe: true }]));
  });

  test("each tool argument says what it is, by the first line of its description", async () => {
    const daemon = answering(() => SEARCH);
    const lookup = daemonLookup(captured(daemon.env));
    expect(await lookup("tool-arguments", { given: new Map([["<NAME>", "search"]]) })).toEqual([
      { value: "query=", help: "What to find" },
      { value: "limit=", help: "How many" },
      { value: "mode=hybrid", help: "Which index" },
      { value: "mode=lexical", help: "Which index" },
      { value: "raw=true", help: undefined },
      { value: "raw=false", help: undefined },
    ]);
  });

  test("a lookup only ever describes the tool, needs a tool, and ignores a run", async () => {
    const daemon = answering(() => report());
    const lookup = daemonLookup(captured(daemon.env));
    expect(await lookup("tool-arguments", { given: new Map() })).toEqual([]);
    expect(daemon.calls).toEqual([]);
    expect(await lookup("tool-arguments", { given: new Map([["<NAME>", "bash"]]) })).toEqual([]);
    expect(sent(daemon)).toEqual([["run_tool", { tool: "bash", describe: true }]]);
  });

  test("a schema without properties, or with odd parts, offers what it can", async () => {
    const schemas = [{}, { properties: [], required: "query" }, { properties: { mode: { enum: [1, "fast"] }, path: { description: 3 } }, required: "path" }];
    let at = 0;
    const daemon = answering(() => definition({ input_schema: schemas[at++] }));
    const lookup = daemonLookup(captured(daemon.env));
    const given = { given: new Map([["<NAME>", "x"]]) };
    expect(await lookup("tool-arguments", given)).toEqual([]);
    expect(await lookup("tool-arguments", given)).toEqual([]);
    expect(await lookup("tool-arguments", given)).toEqual([{ value: "mode=fast", help: undefined }, { value: "path=", help: undefined }]);
  });
});
