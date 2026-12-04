import { afterEach, describe, expect, test } from "bun:test";

import { runCli } from "../src/cli/main.ts";
import type { Env } from "../src/cli/terminal.ts";
import { captured, type Typing } from "./support/cli.ts";
import { ENDED, output, standIn, type StandIn } from "./support/cli_stand_in.ts";

const running: StandIn[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((daemon) => daemon.stop()));
});

function started(...args: Parameters<typeof standIn>): StandIn {
  const daemon = standIn(...args);
  running.push(daemon);
  return daemon;
}

const EMPTY_PAGE = { messages: [], cursor: 0, next_before: 0, has_more_before: false, total_turns: 0, segment: null, previous_segment: null, next_segment: null };

function end(finish: string): Record<string, unknown> {
  return {
    type: "stream_end", content: "", finish_reason: finish,
    metadata: { tokens: { input: 1200, output: 34, cache_read: 1000, cache_write: 5 }, timing: { total_ms: 2500, ttft_ms: 400 }, model: "claude-opus-4-20250514" },
  };
}

const chunk = (text: string, content_type: string): Record<string, unknown> => ({ type: "stream_chunk", text, content_type });
const toolCall = (id: string, name: string, input: unknown): Record<string, unknown> => ({ type: "tool_call", tool_id: id, tool_name: name, input });
const toolResult = (id: string, name: string, out: string, is_error: boolean): Record<string, unknown> => ({ type: "tool_result", tool_id: id, tool_name: name, output: out, is_error });
const bySubagent = (frame: Record<string, unknown>): Record<string, unknown> => ({ ...frame, subagent: "researcher" });
const lines = (...shown: string[]): string => shown.map((line) => `${line}\n`).join("");

const METADATA = "[claude-opus-4 | in:1200 out:34 cache_r:1000 cache_w:5 | ttft:400ms total:2.5s]";

async function replying(args: readonly string[], frames: readonly unknown[], typing: Typing = {}, env: Env = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return await started(() => frames).run(args, typing, env);
}

async function printed(args: readonly string[], frames: readonly unknown[]): Promise<string> {
  const ran = await replying(args, frames);
  expect(ran.stderr).toBe("");
  expect(ran.code).toBe(0);
  return ran.stdout;
}

async function following(env: Env, flags: readonly string[], events: readonly unknown[]): Promise<string> {
  const daemon = started((call) => output(call, EMPTY_PAGE), { events });
  const ran = await daemon.run(["log", "--follow", ...flags], {}, env);
  expect([ran.code, ran.stderr]).toEqual([0, ""]);
  return ran.stdout;
}

describe("a streamed reply", () => {
  test("streams its text, reasoning and tool calls as separate blocks", async () => {
    expect(await printed(["msg", "send", "hi"], [
      { type: "stream_start", regen: false },
      chunk("Hello", "text"),
      chunk("one\ntw", "thinking"),
      chunk("o\nthree\n", "thinking"),
      chunk("four", "thinking"),
      toolCall("t1", "read_file", { path: "notes.md" }),
      toolCall("t2", "list", {}),
      toolResult("t2", "list", "nothing", true),
      toolResult("t1", "read_file", "line one\nline two", false),
      end("tool_use"),
      chunk("five", "thinking"),
      chunk("Done.", "text"),
      end("end_turn"),
    ])).toBe(lines(
      "Hello",
      "",
      " │ ◌ Thinking",
      " │   one",
      " │   two",
      " │   three",
      " │   four",
      " │",
      " │ → read_file · notes.md",
      " │   path: notes.md",
      " │",
      " │ → list",
      " │",
      " │ ✗ error",
      " │   nothing",
      " │",
      " │ ✓ result",
      " │   line one",
      " │   line two",
      " │",
      " │ ◌ Thinking",
      " │   five",
      "",
      "Done.",
      METADATA,
      "",
    ));
  });

  test("that opens with reasoning starts without a gap, and a regenerated one says so", async () => {
    expect(await printed(["msg", "regen"], [
      { type: "stream_start", regen: true },
      chunk("Again.", "thinking"),
      chunk("", "thinking"),
      chunk("Fine.\n", "text"),
      chunk("Really.", "thinking"),
      end("end_turn"),
    ])).toBe(lines(
      "(regenerating...)  │ ◌ Thinking",
      " │   Again.",
      "",
      "Fine.",
      "",
      " │ ◌ Thinking",
      " │   Really.",
      "",
      METADATA,
      "",
    ));
  });

  test("shows a subagent's reasoning and tools between a start and a done line", async () => {
    expect(await printed(["msg", "send", "hi"], [
      chunk("Let me ask.", "text"),
      bySubagent(chunk("Looking\ninto it", "thinking")),
      bySubagent(chunk("", "text")),
      bySubagent(toolCall("t3", "search", { query: "tides" })),
      bySubagent(toolResult("t3", "search", "high at noon", false)),
      bySubagent(end("end_turn")),
      toolCall("t4", "note", {}),
      end("max_tokens"),
    ])).toBe(lines(
      "Let me ask.",
      "",
      " │ » researcher (subagent)",
      " │   Looking",
      " │   into it",
      " │",
      " │ → search · tides",
      " │   query: tides",
      " │",
      " │ ✓ result",
      " │   high at noon",
      " │",
      " │ » researcher done",
      " │",
      " │ → note",
      "",
      METADATA,
      "[reply truncated: it reached the max_tokens ceiling and stops mid-sentence]",
      "",
    ));
  });

  test("shows what the daemon is doing and the pictures it sends inline", async () => {
    expect(await printed(["msg", "send", "hi"], [
      { type: "phase", phase: "thinking" },
      { type: "phase", phase: "tool" },
      { type: "send_image", path: "sea.png", caption: "the sea" },
      chunk("Here.", "text"),
      end("length"),
    ])).toBe(lines(
      "(thinking...) (tool) [img: the sea]",
      "Here.",
      METADATA,
      "[reply truncated: it reached the max_tokens ceiling and stops mid-sentence]",
      "",
    ));
  });

  test("sends its warnings to stderr, and an error ends it as a failure", async () => {
    const ran = await replying(["msg", "send", "hi"], [
      { type: "provider_warning", message: "slow provider" },
      { type: "provider_fallback_warning", provider: "anthropic", from_key: "main", to_key: "spare", kind: "rate_limit", message: "main is rate limited; using spare" },
      { type: "usage_warning", budget: "daily", message: "80% of the daily budget is spent", current_cost: 8, cost_limit: 10, percent_used: 80, crossed_warn_at: [80], period: "day", period_start: "", reset_at: "" },
      { type: "plan_limit_warning", window: "five_hour", limit: "session", message: "the session window is 90% used", percent_used: 90, crossed_warn_at: [90], limit_at: 100, over_limit: false, resets_at: "" },
      { type: "config_warning", path: "chat.model", character: "ada", message: "unknown model" },
      { type: "config_warning", path: "ui.theme", message: "unknown theme" },
      { type: "error", code: "provider_error", message: "the provider hung up" },
      chunk("never shown", "text"),
    ]);
    expect(ran.code).toBe(1);
    expect(ran.stdout).toBe("");
    expect(ran.stderr).toBe(lines(
      "warning: slow provider",
      "warning: main is rate limited; using spare",
      "warning: 80% of the daily budget is spent",
      "warning: the session window is 90% used",
      "config not applied (ada) chat.model: unknown model",
      "the daemon is still running the last config that loaded",
      "config not applied ui.theme: unknown theme",
      "the daemon is still running the last config that loaded",
      "server error [provider_error]: the provider hung up",
    ));
  });

  test("that the daemon finishes with an error, or gives up on, is a failure; one finished after its end is not", async () => {
    const refused = await replying(["msg", "send", "hi"], [chunk("Half", "text"), { type: "request_finished", rid: "r1", outcome: "failed", error: { code: "provider_error", message: "gone quiet" } }]);
    expect([refused.code, refused.stdout, refused.stderr]).toEqual([1, "Half", "server error [provider_error]: gone quiet\n"]);
    const cancelled = await replying(["msg", "send", "hi"], [chunk("Half", "text"), { type: "request_finished", rid: "r1", outcome: "cancelled" }]);
    expect([cancelled.code, cancelled.stderr]).toEqual([1, "error: the reply was cancelled before it finished\n"]);
    expect(await printed(["msg", "send", "hi"], [chunk("All.", "text"), ENDED, chunk("late", "text"), { type: "request_finished", rid: "r1", outcome: "superseded" }, chunk("later", "text")])).toBe("All.\n[opus | in:1 out:2 cache_r:0 cache_w:0 | ttft:0ms total:0ms]\n\n");
    expect(await printed(["msg", "send", "hi"], [{ type: "request_finished", rid: "r1", outcome: "completed" }])).toBe("");
    expect(await printed(["msg", "send", "hi"], [{ type: "request_finished", rid: "r1", outcome: "completed", error: null }])).toBe("");
  });

  test("whose stream stops before it ends has lost the daemon", async () => {
    const ran = await replying(["msg", "send", "hi"], [chunk("Half", "text")]);
    expect([ran.code, ran.stdout]).toEqual([1, "Half"]);
    expect(ran.stderr).toContain("disconnected from server");
  });
});

describe("following the conversation", () => {
  const speakers = (text: string): string[] => {
    const shown = text.split("\n");
    return shown.slice(shown.findIndex((line) => line.startsWith("ada ["))).map((line) => (line.startsWith("ada [") ? "ada" : line));
  };

  test("starts each followed reply's blocks afresh", async () => {
    expect(speakers(await following({}, ["--reasoning"], [
      { type: "ping" },
      { type: "stream_start" },
      chunk("One.", "text"),
      end("end_turn"),
      { type: "stream_start" },
      chunk("Hm.", "thinking"),
      chunk("Two.", "text"),
      end("end_turn"),
      { type: "shutdown" },
      chunk("after the end", "text"),
    ]))).toEqual(["ada", "One.", METADATA, "", "ada", " │ ◌ Thinking", " │   Hm.", "", "Two.", METADATA, "", ""]);
  });

  const pictured = async (env: Env): Promise<string> => await following(env, [], [
    {
      type: "new_message", revision: 1, character: "ada", msg_id: "m_9", role: "assistant", content: "Look.",
      content_blocks: [{ type: "text", text: "Look." }], timestamp: "2026-11-23T10:00:00Z",
      images: [
        { path: "sea.png", caption: "the sea", data: "cG5nLWJ5dGVz" },
        { path: "gone.png", caption: "gone", problem: "missing" },
        { path: "", caption: "nowhere" },
        { path: "clip.mp4", name: "the clip", embed: "e" },
      ],
    },
    { type: "shutdown" },
  ]);

  test("draws a followed reply's pictures for iTerm and skips the ones it cannot show", async () => {
    expect(await pictured({ SHORE_IMAGES: "iterm2" })).toEndWith("Look.\n\n\u001B]1337;File=name=dGhlIHNlYQ==;size=9;inline=1:cG5nLWJ5dGVz\u0007\n[video: the clip]\n");
    expect(await pictured({})).toEndWith("Look.\n\n[img: the sea]\n[video: the clip]\n");
  });

  test("sends a Ghostty terminal its pictures in the kitty protocol", async () => {
    expect(await pictured({ GHOSTTY_RESOURCES_DIR: "/usr/share/ghostty" })).toContain("\u001B_Ga=T,f=100,m=0;cG5nLWJ5dGVz\u001B\\");
  });
});

describe("sending", () => {
  test("a message piped in is sent, trimmed, and the reply streams back", async () => {
    const daemon = started(() => [{ type: "stream_start" }, chunk("Lighting it now.", "text"), ENDED]);
    const ran = await daemon.run(["msg", "send"], { input: "  the lamp is out \n" }, { EDITOR: "true" });
    expect(ran.code).toBe(0);
    expect(ran.stdout).toStartWith("Lighting it now.\n[opus | in:1 out:2");
    expect(daemon.calls.map(({ name, body }) => [name, body])).toEqual([["message", { text: "the lamp is out", stream: true, images: [], image_data: [] }]]);
  });

  test("a subagent's work in a reply is bracketed by its name", async () => {
    const shown = await printed(["msg", "send", "find", "the", "map"], [
      { type: "stream_start" },
      chunk("Let me ask.", "text"),
      { type: "stream_chunk", text: "looking", subagent: "scout" },
      chunk("Found it.\n", "text"),
      ENDED,
    ]);
    const begun = shown.indexOf(" │ » scout (subagent)\n");
    const done = shown.indexOf(" │ » scout done\n");
    expect([shown.indexOf("Let me ask.") < begun, begun < done, done < shown.indexOf("Found it.")]).toEqual([true, true, true]);
  });

  test("a replacement piped into msg edit is sent as the new text", async () => {
    const daemon = started((call) => output(call, { ref: "m_9", edited: true }));
    const ran = await daemon.run(["msg", "edit", "-1"], { input: "new words\n" });
    expect([ran.code, ran.stdout]).toEqual([0, "Edited message -1\n"]);
    expect(daemon.calls.map(({ name, body }) => [name, body])).toEqual([["edit", { ref: "-1", content: "new words" }]]);
  });
});

describe("on the screen", () => {
  const logging = (): StandIn => started((call) => output(call, {
    messages: [{ msg_id: "m_1", role: "assistant", content: "Hi.", content_blocks: [{ type: "text", text: "Hi." }], timestamp: "2026-11-23T10:00:00Z", images: [] }],
    cursor: 0, next_before: 0, has_more_before: false, total_turns: 1, segment: null, previous_segment: null, next_segment: null,
  }));

  test("piped output is plain unless colour is forced, and NO_COLOR still wins", async () => {
    const header = "── current context · 1 turn · since Nov 23 10:00 ";
    const daemon = logging();
    const plain = (await daemon.run(["log"])).stdout;
    expect(plain).toBe("--- current context · 1 turn · since Nov 23 10:00 ---\n\nada [10:00]:\nHi.\n\n");
    expect((await daemon.run(["log"], {}, { FORCE_COLOR: "" })).stdout).toBe(plain);
    expect((await daemon.run(["log"], {}, { FORCE_COLOR: "1" })).stdout).toStartWith(`\u001B[38;5;8m${header}─`);
    const vetoed = (await daemon.run(["log"], {}, { FORCE_COLOR: "1", NO_COLOR: "1" })).stdout;
    expect(vetoed).toStartWith(`${header}─`);
    expect(vetoed).not.toContain("\u001B");
  });

  test("forced colour paints errors on stderr too", async () => {
    const refused = await logging().run(["msg", "edit", "-2", " "], {}, { FORCE_COLOR: "1" });
    expect(refused.stderr).toStartWith("\u001B[38;5;9merror\u001B[0m: `msg edit -2`");
  });

  test("a regeneration notice reaches the screen before a warning that follows it", async () => {
    const daemon = started(() => [{ type: "stream_start", regen: true }, { type: "provider_warning", message: "slow provider" }, chunk("Hello\n", "text"), ENDED]);
    let shown = "";
    const terminal = { ...captured(daemon.env), out: (text: string) => { shown += text; }, err: (text: string) => { shown += text; } };
    expect(await runCli(["msg", "regen"], terminal)).toBe(0);
    expect(shown).toStartWith("(regenerating...) warning: slow provider\nHello\n");
  });

  test("on a terminal a spinner stands in for the daemon's phases, and is cleared before text and before an error", async () => {
    const onScreen = async (frames: readonly unknown[]): Promise<{ code: number; shown: string }> => {
      const daemon = started(() => frames);
      let shown = "";
      const terminal = { ...captured(daemon.env, { outTerminal: true }), out: (text: string) => { shown += text; }, err: (text: string) => { shown += `[err]${text}`; } };
      return { code: await runCli(["msg", "send", "hi"], terminal), shown: shown.replaceAll(/\d+\.\ds\) /g, "Ts) ") };
    };
    const timing = { tokens: { input: 1, output: 2, cache_read: 0, cache_write: 0 }, timing: { total_ms: 5, ttft_ms: 4 }, model: "opus" };
    const { code, shown } = await onScreen([
      { type: "phase", phase: "thinking" },
      chunk("Hello", "text"),
      { ...end("tool_use"), metadata: timing },
      { type: "phase", phase: "tool" },
      { ...ENDED, metadata: timing },
    ]);
    expect(code).toBe(0);
    expect(shown).toStartWith("\r\u001B[2K\u001B[38;5;8m(generating... Ts) \u001B[0m");
    expect(shown).toContain("\r\u001B[2KHello");
    expect(shown).not.toContain("(thinking...) ");
    expect(shown).not.toContain("(tool) ");
    expect(shown).toEndWith("\r\u001B[2K\n\u001B[38;5;8m[opus | in:1 out:2 cache_r:0 cache_w:0 | ttft:4ms total:5ms]\u001B[0m\n\n");
    const around = await onScreen([
      { ...end("tool_use"), metadata: timing },
      { type: "phase", phase: "tool" },
      { type: "provider_warning", message: "slow" },
      { type: "stream_chunk", text: "aside", subagent: "scout" },
      { ...ENDED, subagent: "scout" },
      { ...ENDED, metadata: timing },
    ]);
    expect(around.shown).toContain("(generating... Ts) \u001B[0m\r\u001B[2K[err]warning: slow\n");
    expect(around.shown).toContain("(tool Ts) \u001B[0m\r\u001B[2K\u001B[38;5;8m │   aside\u001B[0m\n");
    const tools = await onScreen([
      toolCall("t1", "read", {}),
      toolResult("t1", "read", "ok", false),
      bySubagent(toolCall("t2", "find", {})),
      bySubagent(toolResult("t2", "find", "found", false)),
      { ...ENDED, metadata: timing },
    ]);
    expect(tools.shown).toStartWith("\r\u001B[2K\u001B[38;5;8m(generating... Ts) \u001B[0m\r\u001B[2K\u001B[38;5;8m │ \u001B[0m\u001B[38;5;11m→ read\u001B[0m\n");
    const find = tools.shown.indexOf("\u001B[38;5;14m→ find\u001B[0m");
    expect(tools.shown.indexOf("\u001B[38;5;10m✓ result\u001B[0m")).toBeGreaterThan(-1);
    expect(tools.shown.indexOf("\u001B[38;5;10m✓ result\u001B[0m")).toBeLessThan(find);
    expect(tools.shown.indexOf("\u001B[38;5;14m✓ result\u001B[0m")).toBeGreaterThan(find);
    const quiet = await onScreen([{ type: "request_finished", rid: "r1", outcome: "completed" }]);
    expect([quiet.code, quiet.shown]).toEqual([0, "\r\u001B[2K\u001B[38;5;8m(generating... Ts) \u001B[0m\r\u001B[2K"]);
    const failed = await onScreen([{ type: "phase", phase: "thinking" }, { type: "error", code: "provider_error", message: "gone" }]);
    expect(failed.code).toBe(1);
    expect(failed.shown).toEndWith("\r\u001B[2K[err]server error [provider_error]: gone\n");
    const finished = await onScreen([{ type: "request_finished", rid: "r1", outcome: "failed", error: { code: "provider_error", message: "gone" } }]);
    expect(finished.shown).toEndWith("\r\u001B[2K[err]server error [provider_error]: gone\n");
  });
});
