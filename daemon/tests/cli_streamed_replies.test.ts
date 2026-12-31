import { afterEach, describe, expect, test } from "bun:test";

import { runCli } from "../src/cli/main.ts";
import type { Env } from "../src/cli/terminal.ts";
import { streamReply } from "../src/cli/reply.ts";
import { CLIENT_VERSION } from "../src/cli/skew.ts";
import { captured, cliHome, signInFile, type Typing } from "./support/cli.ts";
import { ENDED, output, standIn, type StandIn } from "./support/cli_stand_in.ts";
import { rejectionOf } from "./support/outcome.ts";
import { until } from "./support/until.ts";

const running: StandIn[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((daemon) => daemon.stop()));
});

function started(...args: Parameters<typeof standIn>): StandIn {
  const daemon = standIn(...args);
  running.push(daemon);
  return daemon;
}

const EMPTY_PAGE = { messages: [], cursor: 0, next_before: 0, has_more_before: false, total_turns: 0, handover: null, segment: null, previous_segment: null, next_segment: null };

function end(finish: string): Record<string, unknown> {
  return {
    type: "stream_end", content: "", finish_reason: finish,
    metadata: { tokens: { input: 1200, output: 34, cache_read: 1000, cache_write: 5 }, timing: { total_ms: 2500, ttft_ms: 400 }, model: "claude-opus-4-20250514" },
  };
}

const chunk = (text: string, content_type: string): Record<string, unknown> => ({ type: "stream_chunk", text, content_type });
const toolCall = (id: string, name: string, input: unknown): Record<string, unknown> => ({ type: "tool_call", tool_id: id, tool_name: name, input });
const toolResult = (id: string, name: string, out: string, is_error: boolean): Record<string, unknown> => ({ type: "tool_result", tool_id: id, tool_name: name, output: out, is_error });
const lines = (...shown: string[]): string => shown.map((line) => `${line}\n`).join("");

const SUMMARY = "claude-opus-4 · in 1.2K · out 34 · cache read 1.0K · cache write 5 · 2.5s, first token 400ms\n";
const TRUNCATED = "warning: reply reached max_output_tokens and was truncated\n";

async function replying(args: readonly string[], frames: readonly unknown[], typing: Typing = {}, env: Env = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return await started(() => frames).run(args, typing, env);
}

async function printed(args: readonly string[], frames: readonly unknown[], noted = SUMMARY): Promise<string> {
  const ran = await replying(args, frames);
  expect([ran.code, ran.stderr]).toEqual([0, noted]);
  return ran.stdout;
}

async function following(env: Env, flags: readonly string[], events: readonly unknown[], noted = ""): Promise<string> {
  const daemon = started((call) => output(call, EMPTY_PAGE), { events });
  const ran = await daemon.run(["log", "--follow", ...flags], {}, env);
  expect([ran.code, ran.stderr]).toEqual([0, noted]);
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
    ));
  });

  test("that opens with reasoning starts without a gap, and a regenerated one is printed like any other", async () => {
    expect(await printed(["msg", "regen"], [
      { type: "stream_start", regen: true },
      chunk("Again.", "thinking"),
      chunk("", "thinking"),
      chunk("Fine.\n", "text"),
      chunk("Really.", "thinking"),
      end("end_turn"),
    ])).toBe(lines(
      " │ ◌ Thinking",
      " │   Again.",
      "",
      "Fine.",
      "",
      " │ ◌ Thinking",
      " │   Really.",
    ));
  });

  test("goes on after a round that ends in tool calls, and a reply cut off at the limit says so", async () => {
    expect(await printed(["msg", "send", "hi"], [
      chunk("Let me look.", "text"),
      toolCall("t3", "search", { query: "tides" }),
      end("tool_use"),
      toolResult("t3", "search", "high at noon", false),
      chunk("Noon.", "text"),
      end("max_tokens"),
      chunk("never shown", "text"),
    ], SUMMARY + TRUNCATED)).toBe(lines(
      "Let me look.",
      "",
      " │ → search · tides",
      " │   query: tides",
      " │",
      " │ ✓ result",
      " │   high at noon",
      "Noon.",
    ));
  });

  test("shows the pictures it sends inline, and leaves what the daemon is doing to the spinner", async () => {
    expect(await printed(["msg", "send", "hi"], [
      { type: "phase", phase: "thinking" },
      { type: "phase", phase: "tool" },
      { type: "send_image", path: "sea.png", caption: "the sea" },
      chunk("Here.", "text"),
      end("length"),
    ], SUMMARY + TRUNCATED)).toBe(lines(
      "[img: the sea]",
      "Here.",
    ));
  });

  test("draws the pictures it sends in a terminal that can, and only names them when it is told not to", async () => {
    const frames = [{ type: "send_image", path: "lamp.png", caption: "the lamp", data: "cG5nLWJ5dGVz" }, chunk("It is lit.", "text"), end("end_turn")];
    const seen = async (env: Env): Promise<string> => (await replying(["msg", "send", "Is the lamp lit?"], frames, {}, env)).stdout;
    expect(await seen({ TERM: "xterm-kitty" })).toBe("\u001B_Ga=T,f=100,m=0;cG5nLWJ5dGVz\u001B\\\nIt is lit.\n");
    expect(await seen({ TERM_PROGRAM: "iTerm.app" })).toBe("\u001B]1337;File=name=dGhlIGxhbXA=;size=9;inline=1:cG5nLWJ5dGVz\u0007\nIt is lit.\n");
    expect(await seen({ TERM: "xterm-kitty", SHORE_IMAGES: "no" })).toBe("[img: the lamp]\nIt is lit.\n");
  });

  test("still says it was cut off at the limit when it is to be quiet", async () => {
    expect(await printed(["msg", "send", "--quiet", "hi"], [chunk("Noon.", "text"), end("max_tokens")], TRUNCATED)).toBe("Noon.\n");
  });

  test("leaves pictures out of the words alone and out of JSON", async () => {
    const frames = [chunk("Look.", "text"), { type: "send_image", path: "/tmp/sea.png", caption: "The sea" }, end("end_turn")];
    expect(await printed(["msg", "send", "--content", "hi"], frames, "")).toBe("Look.\n");
    expect(JSON.parse(await printed(["msg", "send", "--json", "hi"], [...frames, { type: "request_finished", rid: "r1", outcome: "completed" }], ""))).toMatchObject({ content: "Look." });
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
      "warning: chat.model for ada not applied: unknown model; keeping previous configuration",
      "warning: ui.theme not applied: unknown theme; keeping previous configuration",
      "error: the provider hung up",
    ));
  });

  test("that the daemon finishes with an error, or gives up on, is a failure; one finished after its end is not", async () => {
    const refused = await replying(["msg", "send", "hi"], [chunk("Half", "text"), { type: "request_finished", rid: "r1", outcome: "failed", error: { code: "provider_error", message: "gone quiet" } }]);
    expect([refused.code, refused.stdout, refused.stderr]).toEqual([1, "Half", "error: gone quiet\n"]);
    const cancelled = await replying(["msg", "send", "hi"], [chunk("Half", "text"), { type: "request_finished", rid: "r1", outcome: "cancelled" }]);
    expect([cancelled.code, cancelled.stderr]).toEqual([1, "error: reply cancelled before completion\n"]);
    expect(await printed(["msg", "send", "hi"], [chunk("All.", "text"), ENDED, chunk("late", "text"), { type: "request_finished", rid: "r1", outcome: "superseded" }, chunk("later", "text")], "opus · in 1 · out 2 · 0ms, first token 0ms\n")).toBe("All.\n");
    expect(await printed(["msg", "send", "hi"], [{ type: "request_finished", rid: "r1", outcome: "completed" }], "")).toBe("");
    expect(await printed(["msg", "send", "hi"], [{ type: "request_finished", rid: "r1", outcome: "completed", error: null }], "")).toBe("");
  });

  test("whose stream stops before it ends has lost the daemon", async () => {
    const ran = await replying(["msg", "send", "hi"], [chunk("Half", "text")]);
    expect([ran.code, ran.stdout]).toEqual([1, "Half"]);
    expect(ran.stderr).toContain("connection to daemon lost");
  });
});

describe("a reply cut short from this side", () => {
  const frames = async function* (shown: string, failure: unknown) { await Promise.resolve(); if (shown !== "") yield chunk(shown, "text") as never; throw failure; };
  const cut = async (shown: string, failure: unknown, options: Parameters<typeof streamReply>[3] = {}, typing: Typing = {}) => {
    const terminal = captured({}, typing);
    await streamReply(frames(shown, failure), terminal, undefined, options);
    return [terminal.stdout, terminal.stderr];
  };
  const stopped = (): AbortSignal => { const stop = new AbortController(); stop.abort(); return stop.signal; };

  test("says so on a line of its own and is no failure, however the stopping shows", async () => {
    expect(await cut("Half", new Error("socket closed"), { signal: stopped() })).toEqual(["Half\n", "Cancelled\n"]);
    expect(await cut("Half", new DOMException("stop", "AbortError"))).toEqual(["Half\n", "Cancelled\n"]);
    expect(await cut("A line.\n", new DOMException("stop", "AbortError"))).toEqual(["A line.\n", "Cancelled\n"]);
    expect(await cut("", new DOMException("stop", "AbortError"))).toEqual(["", "Cancelled\n"]);
  });

  test("any other end is a failure", async () => {
    for (const failure of [new Error("socket closed"), new DOMException("late", "TimeoutError"), Object.assign(new Error("not ours"), { name: "AbortError" })]) {
      expect(await rejectionOf(cut("Half", failure, { signal: new AbortController().signal }))).toBe(failure);
    }
  });

  test("clears the spinner before it says so", async () => {
    let shown = "";
    const terminal = { ...captured({}, { outTerminal: true }), out: (text: string) => { shown += text; }, err: (text: string) => { shown += `[err]${text}`; } };
    await streamReply(frames("", new DOMException("stop", "AbortError")), terminal);
    expect(shown).toEndWith("\r\u001B[2K[err]Cancelled\n");
  });

  test("by Ctrl+C is stopped at the daemon too, and Ctrl+C is let go of once a reply is over", async () => {
    let cancels = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch: (request) => {
        const { pathname } = new URL(request.url);
        if (pathname === "/api/hello") return Response.json({ server_name: "shore", server_version: CLIENT_VERSION, characters: [], selected_character: "ada", selected_thread: "main" });
        if (pathname === "/api/op/cancel") { cancels += 1; return new Response(null, { status: 204 }); }
        return new Response(new ReadableStream({ start: (controller) => { controller.enqueue(new TextEncoder().encode(`${JSON.stringify(chunk("Half", "text"))}\n`)); } }));
      },
    });
    const origin = `http://127.0.0.1:${String(server.port)}`;
    const env = { ...cliHome(), SHORE_ADDR: origin };
    signInFile(env, origin, "tok");
    const before = process.listenerCount("SIGINT");
    const terminal = captured(env);
    const sending = runCli(["msg", "send", "hi"], terminal);
    await until(() => terminal.stdout === "Half", "the first words");
    expect(process.listenerCount("SIGINT")).toBe(before + 1);
    process.emit("SIGINT");
    expect([await sending, terminal.stdout, terminal.stderr]).toEqual([0, "Half\n", "Cancelled\n"]);
    await until(() => cancels === 1, "the cancel");
    await server.stop(true);
    await printed(["msg", "send", "hi"], [chunk("All.", "text"), end("end_turn")]);
    expect(process.listenerCount("SIGINT")).toBe(before);
  });
});

describe("following the conversation", () => {
  test("as JSON prints each event but pings, ends when the daemon stops, and fails when another reader has it or the daemon is lost", async () => {
    const follow = async (...events: unknown[]) => {
      const daemon = started((call) => output(call, EMPTY_PAGE), { events });
      const ran = await daemon.run(["log", "--follow", "--json"]);
      return [ran.code, ran.stdout.split("\n").filter((line) => line !== "").slice(1).map((line) => (JSON.parse(line) as { type: string }).type), ran.stderr];
    };
    const problem = { type: "error", code: "internal_error", message: "odd" };
    expect(await follow({ type: "ping" }, problem, { type: "shutdown" })).toEqual([0, ["error"], ""]);
    expect(await follow(problem, { type: "error", code: "busy", message: "someone else is following" }, problem)).toEqual([1, ["error"], "error: someone else is following\n"]);
    const lost = await follow(problem);
    expect([lost[0], lost[1], String(lost[2]).includes("connection to daemon lost")]).toEqual([1, ["error"], true]);
  });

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
    ], SUMMARY + SUMMARY))).toEqual(["ada", "One.", "", "ada", " │ ◌ Thinking", " │   Hm.", "", "Two.", "", ""]);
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
    expect([ran.code, ran.stdout, ran.stderr]).toEqual([0, "Lighting it now.\n", "opus · in 1 · out 2 · 0ms, first token 0ms\n"]);
    expect(daemon.calls.map(({ name, body }) => [name, body])).toEqual([["message", { text: "the lamp is out", stream: true, images: [], image_data: [] }]]);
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
    cursor: 0, next_before: 0, has_more_before: false, total_turns: 1, handover: null, segment: null, previous_segment: null, next_segment: null,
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
    expect(refused.stderr).toBe("\u001B[38;5;9merror\u001B[0m: cannot replace -2 with empty text; use `shore msg delete -2` to delete it\n");
  });

  test("a warning, the reply and its summary reach the screen in the order they came", async () => {
    const daemon = started(() => [{ type: "stream_start", regen: true }, { type: "provider_warning", message: "slow provider" }, chunk("Hello\n", "text"), ENDED]);
    let shown = "";
    const terminal = { ...captured(daemon.env), out: (text: string) => { shown += text; }, err: (text: string) => { shown += text; } };
    expect(await runCli(["msg", "regen"], terminal)).toBe(0);
    expect(shown).toBe("warning: slow provider\nHello\nopus · in 1 · out 2 · 0ms, first token 0ms\n");
  });

  test("on a terminal a spinner stands in for the daemon's phases, and is cleared before text and before an error", async () => {
    const onScreen = async (frames: readonly unknown[], ...options: string[]): Promise<{ code: number; shown: string }> => {
      const daemon = started(() => frames);
      let shown = "";
      const terminal = { ...captured(daemon.env, { outTerminal: true }), out: (text: string) => { shown += text; }, err: (text: string) => { shown += `[err]${text}`; } };
      return { code: await runCli(["msg", "send", ...options, "hi"], terminal), shown: shown.replaceAll(/\d+\.\ds\) /g, "Ts) ") };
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
    expect(shown).toEndWith("\r\u001B[2K\n[err]opus · in 1 · out 2 · 5ms, first token 4ms\n");
    const around = await onScreen([
      { ...end("tool_use"), metadata: timing },
      { type: "phase", phase: "tool" },
      { type: "provider_warning", message: "slow" },
      { ...end("tool_use"), metadata: timing },
      chunk("aside", "text"),
      { ...ENDED, metadata: timing },
    ]);
    expect(around.shown).toContain("(generating... Ts) \u001B[0m\r\u001B[2K[err]warning: slow\n");
    expect(around.shown).toContain("(tool Ts) \u001B[0m\r\u001B[2Kaside");
    const tools = await onScreen([
      toolCall("t1", "read", {}),
      toolResult("t1", "read", "ok", false),
      { ...ENDED, metadata: timing },
    ]);
    expect(tools.shown).toStartWith("\r\u001B[2K\u001B[38;5;8m(generating... Ts) \u001B[0m\r\u001B[2K\u001B[38;5;8m │ \u001B[0m\u001B[38;5;11m→ read\u001B[0m\n");
    expect(tools.shown).toContain("\u001B[38;5;10m✓ result\u001B[0m");
    const quiet = await onScreen([{ type: "request_finished", rid: "r1", outcome: "completed" }]);
    expect([quiet.code, quiet.shown]).toEqual([0, "\r\u001B[2K\u001B[38;5;8m(generating... Ts) \u001B[0m\r\u001B[2K"]);
    const hushed = await onScreen([{ type: "phase", phase: "thinking" }, chunk("Hello", "text"), { ...ENDED, metadata: timing }], "--quiet");
    expect([hushed.code, hushed.shown], "a quiet reply is its words alone").toEqual([0, "Hello\n"]);
    const failed = await onScreen([{ type: "phase", phase: "thinking" }, { type: "error", code: "provider_error", message: "gone" }]);
    expect(failed.code).toBe(1);
    expect(failed.shown).toEndWith("\r\u001B[2K[err]error: gone\n");
    const finished = await onScreen([{ type: "request_finished", rid: "r1", outcome: "failed", error: { code: "provider_error", message: "gone" } }]);
    expect(finished.shown).toEndWith("\r\u001B[2K[err]error: gone\n");
  });
});
