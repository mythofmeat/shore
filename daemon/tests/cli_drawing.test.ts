import { describe, expect, jest, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { abbreviateModel, ellipsize, formatDurationMs, painted, primaryToolArg, processBody, processWrapWidth, sectionHeader, speakerTone, textLines, thinkingLine, wrapLine, type Screen } from "../src/cli/drawing.ts";
import { picture, pictures, protocolOf, surroundings } from "../src/cli/pictures.ts";
import { reflowReasoning, settledReasoning } from "../src/cli/reasoning.ts";
import { ReplyWriter, Spinner, spinnerLine, tagOf } from "../src/cli/reply.ts";
import { formatToolInput, formatToolOutput } from "../src/cli/tool_display.ts";
import { followedMessage, followedReplyStart, messageWords } from "../src/cli/transcript.ts";
import type { ServerMessage } from "../src/protocol/server.ts";
import type { ImageRef } from "../src/protocol/types.ts";
import { testRunRoot } from "./support/tmp.ts";

const PLAIN: Screen = { coloured: false, decorated: true, width: 80 };
const COLOURED: Screen = { coloured: true, decorated: true, width: 80 };

describe("drawing", () => {
  test("a toned text is wrapped in its colour, and plain text is left bare", () => {
    expect(painted(COLOURED, "good", "ok")).toBe("\u001B[38;5;10mok\u001B[0m");
    expect(painted(PLAIN, "good", "ok")).toBe("ok");
    expect(sectionHeader(COLOURED, "Alternates", "")).toBe(`\u001B[38;5;15m── Alternates ${"─".repeat(66)}\u001B[0m\n`);
  });

  test("a speaker's colour comes from their name", () => {
    expect(["ada", "bo", "Assistant", "", "日本", "ed", "hal", "ivy", "lu", "pia"].map(speakerTone)).toEqual([5, 9, 5, 13, 3, 2, 12, 6, 10, 13]);
  });

  test("a text longer than its room ends in an ellipsis", () => {
    expect(ellipsize("lighthouse", 5)).toBe("ligh…");
    expect(ellipsize("light", 5)).toBe("light");
    expect(ellipsize("éééééé", 5)).toBe("éééé…");
  });

  test("lines lose a final empty one and their carriage returns", () => {
    expect(textLines("a\r\nb\n")).toEqual(["a", "b"]);
    expect(textLines("a\n\n")).toEqual(["a", ""]);
    expect(textLines("")).toEqual([]);
  });

  test("a process body wraps to the terminal and keeps each line's indent", () => {
    const long = "word ".repeat(14);
    expect(processBody(PLAIN, `input:\n  ${long}\n\n`)).toBe(` │   input:\n │     ${long.trimEnd()}\n │\n`);
    expect(processBody(PLAIN, "")).toBe("");
    expect([processWrapWidth({ ...PLAIN, width: 80 }), processWrapWidth({ ...PLAIN, width: 30 }), processWrapWidth({ ...PLAIN, width: 29 })]).toEqual([75, 25, 24]);
    expect(processBody({ ...PLAIN, width: 20 }, `${" ".repeat(10)}aaaaaaaa bbbbbbbb`)).toBe(` │   ${" ".repeat(10)}aaaaaaaa\n │   ${" ".repeat(10)}bbbbbbbb\n`);
    expect(processBody({ ...PLAIN, width: 20 }, `${" ".repeat(10)}aaaaaaa bbbbbbbb`)).toBe(` │   ${" ".repeat(10)}aaaaaaa bbbbbbbb\n`);
    expect(processBody({ ...PLAIN, width: 20 }, `  ${"abc ".repeat(6)}`)).toBe([" │     abc abc abc abc abc", " │     abc", ""].join("\n"));
    expect(processBody({ ...PLAIN, width: 30 }, `        ${"abcd ".repeat(6)}`)).toBe([" │           abcd abcd abcd", " │           abcd abcd abcd", ""].join("\n"));
    expect(thinkingLine({ ...PLAIN, width: 35 }, "word ".repeat(16))).toBe([" │   word word word word word word", " │   word word word word word word", " │   word word word word", ""].join("\n"));
    expect(thinkingLine({ ...PLAIN, width: 10 }, "word ".repeat(6))).toBe([" │   word word word word word", " │   word", ""].join("\n"));
    expect(thinkingLine(PLAIN, "  ")).toBe(" │\n");
    expect(thinkingLine(COLOURED, "hm")).toBe("\u001B[38;5;8m │   hm\u001B[0m\n");
  });

  test("words wrap onto a new line only when the next one would not fit", () => {
    expect(wrapLine("one two three", 7)).toEqual(["one two", "three"]);
    expect(wrapLine("one two three", 6)).toEqual(["one", "two", "three"]);
    expect(wrapLine("", 6)).toEqual([""]);
    expect(wrapLine("éé ü", 4)).toEqual(["éé ü"]);
  });

  test("a tool is named by its first argument that says something", () => {
    expect(primaryToolArg({ path: "  ", command: " ls -la " })).toBe("ls -la");
    expect(primaryToolArg({ query: "q".repeat(61) })).toBe(`${"q".repeat(59)}…`);
    expect(primaryToolArg({ query: "q".repeat(60) })).toBe("q".repeat(60));
    expect(primaryToolArg({ other: "x", name: 3, key: "k" })).toBe("k");
    expect([primaryToolArg({ other: "x" }), primaryToolArg(["path"]), primaryToolArg(null), primaryToolArg("path")]).toEqual([undefined, undefined, undefined, undefined]);
  });

  test("a model loses only a trailing eight-digit date", () => {
    for (const [model, shown] of [["claude-opus-4-20250514", "claude-opus-4"], ["claude-3-5", "claude-3-5"], ["model-2025051x", "model-2025051x"], ["model-123456789", "model-123456789"], ["opus", "opus"]] as const) expect(abbreviateModel(model)).toBe(shown);
  });

  test("a duration is shown in the largest unit it reaches with a fraction of that unit", () => {
    for (const [ms, shown] of [[0, "0ms"], [999, "999ms"], [1_000, "1.0s"], [1_250, "1.2s"], [59_999, "59.9s"], [60_000, "1.00m"], [90_000, "1.50m"], [3_599_999, "59.99m"], [3_600_000, "1.00h"], [5_436_000, "1.51h"], [90_000_000, "25.00h"]] as const) expect(formatDurationMs(ms)).toBe(shown);
  });
});

describe("tool display", () => {
  test("JSON output reads as indented lines, and anything else as it came", () => {
    expect(formatToolOutput("plain text\n\n")).toBe("plain text");
    expect(formatToolOutput("{\"path\":\"notes.md\",\"empty\":\"\",\"files\":[\"a.md\",\"b.md\"],\"hits\":[{\"n\":1},2],\"match\":{\"line\":3,\"text\":\"hi\\nthere\"},\"none\":null,\"blank\":{},\"nothing\":[]}")).toBe([
      "path: notes.md",
      "empty: \"\"",
      "files: [a.md, b.md]",
      "hits:",
      "  -",
      "    n: 1",
      "  - 2",
      "match:",
      "  line: 3",
      "  text:",
      "    hi",
      "    there",
      "none: null",
      "blank: {}",
      "nothing: []",
    ].join("\n"));
    expect(formatToolOutput("[1, true]")).toBe("[1, true]");
    expect(formatToolOutput("\"one\\ntwo\"")).toBe("one\ntwo");
    expect(formatToolOutput("{}")).toBe("{}");
    expect(formatToolOutput("[[1, \"a\\nb\"], {\"k\": [true]}]")).toBe(["-", "  - 1", "  -", "    a", "    b", "-", "  k: [true]"].join("\n"));
    expect(formatToolInput({ a: [{}] })).toBe("a: [{}]");
  });

  test("output over the limit is cut at a character and says how long it was", () => {
    expect(formatToolOutput("abcdef", 6)).toBe("abcdef");
    expect(formatToolOutput("abcdef", 4)).toBe("abcd\n... truncated, 6 bytes total");
    expect(formatToolOutput("éé", 3)).toBe("é\n... truncated, 4 bytes total");
    expect(formatToolOutput("abcdef")).toBe("abcdef");
  });

  test("tool input leaves out an empty object and is cut like output", () => {
    expect(formatToolInput({})).toBeUndefined();
    expect(formatToolInput({ query: "cache" }, 5)).toBe("query\n... truncated, 12 bytes total");
    expect(formatToolInput("text")).toBe("text");
    expect([formatToolInput(42), formatToolInput(null), formatToolInput(false)]).toEqual(["42", "null", "false"]);
  });
});

describe("reasoning", () => {
  test("a line broken mid-sentence is joined, and paragraphs and lists keep their breaks", () => {
    expect(reflowReasoning("Thinking about\n the cache\n.\r\n\r\nNext:\n - check")).toBe("Thinking about the cache.\n\nNext:\n - check");
    expect(reflowReasoning("one\r two\n* three\n+ four\n-five\n, and\n,x\nend\n")).toBe("one two\n* three\n+ four\n-five, and\n,x\nend\n");
    expect(settledReasoning("Done.\n\n")).toBe("Done.");
  });

  test("streamed as short fragments between blank runs, it is joined back into sentences", () => {
    const fragments = ["The user", " asks about", " the light", "house.", " It is", " lit.", "Check", " README.", "md", " first:", "then", " answer."];
    expect(reflowReasoning(fragments.join("\n\n\n"))).toBe("The user asks about the lighthouse. It is lit. Check README.md first: then answer.");
    expect(reflowReasoning(["Read", " the", " README.", "md", " at", " NASA.", "gov", " now!", "Then", " go;", "next", " 2:", "3"].join("\n\n\n"))).toBe("Read the README.md at NASA.gov now! Then go; next 2: 3");
    expect(reflowReasoning(["Ask", "the", "Nasa.", "team", "now!", "go", "Wait?", "see", "1:", "2"].join("\n\n\n"))).toBe("AsktheNasa. teamnow! goWait? see1: 2");
  });

  test("that only looks a little like a fragment stream keeps its breaks", () => {
    const words = ["One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight"];
    for (const text of [
      words.join("\n"),
      `${words.slice(0, 6).join("\n\n\n")}\nSeven\nEight`,
      words.slice(0, 7).join("\n\n\n"),
      words.map((word) => `${word} is a line too long to be a fragment`).join("\n\n\n"),
      [...words.slice(0, 5).map((word) => `${word} is a line too long to be a fragment`), ...words.slice(5)].join("\n\n\n"),
    ]) expect(reflowReasoning(text)).toBe(text);
    const mostlyShort = [...words.slice(0, 6), "Seven is a line too long to be a fragment", "Eight"];
    expect(reflowReasoning(mostlyShort.join("\n\n\n"))).toBe(mostlyShort.join(""));
  });

  test("a fragment stream needs six blank runs, a run for every four fragments, and three in four fragments of 24 characters or fewer", () => {
    const shortOnes = (count: number): string[] => Array.from({ length: count }, (_, at) => `f${String(at).padStart(2, "0")}`);
    const long = "x".repeat(30);
    const stream = (fragments: string[]): string => fragments.map((fragment, at) => (at === 0 ? fragment : `${at <= 6 ? "\n\n\n" : "\n"}${fragment}`)).join("");
    const atTheEdge = [...shortOnes(17), "y".repeat(24), ...Array.from({ length: 6 }, () => long)];
    expect(reflowReasoning(stream(atTheEdge))).toBe(atTheEdge.join(""));
    const tooFewRuns = [...shortOnes(19), ...Array.from({ length: 6 }, () => long)];
    expect(reflowReasoning(stream(tooFewRuns))).toBe(stream(tooFewRuns));
    const tooFewShort = [...shortOnes(17), "y".repeat(25), ...Array.from({ length: 6 }, () => long)];
    expect(reflowReasoning(stream(tooFewShort))).toBe(stream(tooFewShort));
  });

  test("a rejoined fragment runs on after an initial's full stop, but not after a number's", () => {
    expect(reflowReasoning(["Use", " version 2.", "Then", " plan A.", "b", " go", " on", " now"].join("\n\n\n"))).toBe("Use version 2. Then plan A.b go on now");
  });
});

describe("pictures", () => {
  const around = (env: Record<string, string>): ReturnType<typeof protocolOf> => protocolOf(surroundings(env));

  test("the terminal's picture protocol is the one asked for, else the one it is known to speak", () => {
    expect([around({ SHORE_IMAGES: "Kitty" }), around({ SHORE_IMAGES: "iterm2" }), around({ SHORE_IMAGES: "ITERM" }), around({ SHORE_IMAGES: "none", TERM: "xterm-kitty" })]).toEqual(["kitty", "iterm2", "iterm2", undefined]);
    expect([around({ TERM_PROGRAM: "iTerm.app" }), around({ TERM_PROGRAM: "ghostty" }), around({ TERM_PROGRAM: "WezTerm", KITTY_WINDOW_ID: "1" }), around({ GHOSTTY_BIN_DIR: "/x" }), around({ TERM: "xterm-kitty" }), around({ TERM: "xterm-256color", TERM_PROGRAM: "vscode" }), around({})]).toEqual(["iterm2", "kitty", "kitty", "kitty", "kitty", undefined, undefined]);
  });

  test("a picture is drawn from its data, else read from its file, else named", () => {
    const folder = mkdtempSync(join(testRunRoot(), "pictures-"));
    const path = join(folder, "sea.png");
    writeFileSync(path, "png-bytes");
    expect(picture({ SHORE_IMAGES: "iterm2" }, "x.png", null, "cG5nLWJ5dGVz")).toBe("\u001B]1337;File=name=eC5wbmc=;size=9;inline=1:cG5nLWJ5dGVz\u0007\n");
    expect(picture({ SHORE_IMAGES: "kitty" }, path, "the sea", "not base64!")).toBe("\u001B_Ga=T,f=100,m=0;cG5nLWJ5dGVz\u001B\\\n");
    expect(picture({ SHORE_IMAGES: "kitty" }, join(folder, "gone.png"), "gone", undefined)).toBe("[img: gone]\n");
    expect(picture({}, path, undefined, "cG5nLWJ5dGVz")).toBe(`[img: ${path}]\n`);
  });

  test("a big picture goes to kitty in pieces of 4096, each saying whether more follow", () => {
    const encoded = Buffer.alloc(3 * 4096 + 3).toString("base64");
    const drawn = picture({ SHORE_IMAGES: "kitty" }, "big.png", null, encoded);
    const pieces = drawn.slice(0, -1).split("\u001B\\").filter((piece) => piece !== "");
    expect(pieces.map((piece) => piece.slice(0, piece.indexOf(";") + 1))).toEqual(["\u001B_Ga=T,f=100,m=1;", "\u001B_Gm=1;", "\u001B_Gm=1;", "\u001B_Gm=1;", "\u001B_Gm=0;"]);
    expect(pieces.map((piece) => piece.slice(piece.indexOf(";") + 1).length)).toEqual([4096, 4096, 4096, 4096, 4]);
    expect(drawn.endsWith("\u001B\\\n")).toBe(true);
  });

  test("a message's pictures skip the ones with a problem or no file, and a video is named", () => {
    const images: ImageRef[] = [
      { path: "sea.png", caption: "the sea", data: "cG5nLWJ5dGVz" },
      { path: "gone.png", caption: "gone", problem: "missing" },
      { path: "", caption: "nowhere" },
      { path: "clip.mp4", name: "the clip", embed: "e" },
      { path: "clip.WEBM", embed: "e" },
      { path: "film.mov", name: "film", embed: "e", data: "cG5nLWJ5dGVz" },
      { path: "plain.mp4", name: "plain", data: "cG5nLWJ5dGVz" },
    ] as ImageRef[];
    expect(pictures({}, images)).toBe("[img: the sea]\n[video: the clip]\n[video: clip.WEBM]\n[img: film]\n[img: plain]\n");
  });
});

describe("the spinner", () => {
  test("its line names the phase, how long it has run, and the model", () => {
    expect(spinnerLine("thinking", "opus", 1.26)).toBe("(thinking... 1.3s · opus) ");
    expect(spinnerLine("", undefined, 0)).toBe("(generating... 0.0s) ");
    expect(spinnerLine("tool", undefined, 12)).toBe("(tool 12.0s) ");
    expect(spinnerLine("tool", "claude-opus-4-20250514", 2)).toBe("(tool 2.0s · claude-opus-4) ");
  });

  test("once started, shows the latest phase and model, and is cleared once", () => {
    let clock = 1000;
    let shown = "";
    const spinner = new Spinner(PLAIN, true, (text) => {
      shown += text;
    }, () => clock);
    expect([spinner.line(), spinner.active]).toEqual([undefined, false]);
    spinner.start();
    expect(spinner.active).toBe(true);
    expect(shown).toBe("\r\u001B[2K(generating... 0.0s) ");
    clock = 2050;
    spinner.setPhase({ phase: "thinking" });
    expect(spinner.line()).toBe("(thinking... 1.1s) ");
    clock = 2260;
    spinner.setPhase({ phase: "tool", model: "claude-opus-4-20250514" });
    spinner.setPhase({ phase: "thinking", model: null });
    expect(spinner.line()).toBe("(thinking... 1.3s · claude-opus-4) ");
    shown = "";
    spinner.clear();
    spinner.clear();
    expect([shown, spinner.active, spinner.line()]).toEqual(["\r\u001B[2K", false, undefined]);
  });

  test("redraws itself every 200 ms while it runs, and not after", () => {
    jest.useFakeTimers();
    try {
      let draws = 0;
      const spinner = new Spinner(PLAIN, true, () => {
        draws += 1;
      }, () => 0);
      spinner.start();
      jest.advanceTimersByTime(199);
      expect(draws).toBe(1);
      jest.advanceTimersByTime(1);
      expect(draws).toBe(2);
      jest.advanceTimersByTime(400);
      expect(draws).toBe(4);
      spinner.clear();
      jest.advanceTimersByTime(1000);
      expect(draws).toBe(5);
    } finally {
      jest.useRealTimers();
    }
  });

  test("never starts where output is not a terminal", () => {
    let shown = "";
    const spinner = new Spinner(PLAIN, false, (text) => {
      shown += text;
    });
    spinner.start();
    spinner.clear();
    expect([spinner.active, spinner.line(), shown]).toEqual([false, undefined, ""]);
  });
});

const NO_NOTES = { summary: () => {}, warn: () => {} };

describe("reply pieces", () => {
  test("a frame's subagent and task are read only when they are names", () => {
    const frame = { type: "stream_chunk", text: "", subagent: "scout", task_id: 3 } as unknown as ServerMessage;
    expect([tagOf(frame, "subagent"), tagOf(frame, "task_id")]).toEqual(["scout", undefined]);
  });

  test("a reply writer ends a line of text before a block, and a new reply starts afresh", () => {
    let shown = "";
    const reply = new ReplyWriter(PLAIN, (text) => {
      shown += text;
    }, NO_NOTES);
    reply.chunk({ text: "Hi", content_type: "text" });
    reply.toolResult({ output: "fine", is_error: false }, "good");
    reply.reset();
    reply.chunk({ text: "Again\n", content_type: "text" });
    reply.chunk({ text: "", content_type: "thinking" });
    expect(shown).toBe("Hi\n\n │ ✓ result\n │   fine\nAgain\n\n │ ◌ Thinking\n");
  });

  const writer = (): { reply: ReplyWriter; shown: () => string; noted: () => string } => {
    let shown = "";
    let noted = "";
    const notes = {
      summary: (text: string) => {
        noted += `${text}\n`;
      },
      warn: (text: string) => {
        noted += `warning: ${text}\n`;
      },
    };
    return { reply: new ReplyWriter(PLAIN, (text) => {
      shown += text;
    }, notes), shown: () => shown, noted: () => noted };
  };
  const ended = { metadata: { model: "opus", tokens: { input: 1, output: 2, cache_read: 0, cache_write: 0 }, timing: { total_ms: 0, ttft_ms: 0 } }, finish_reason: "end_turn" };

  test("a reply that opens with a tool runs its next block down the same channel, and its summary is a note", () => {
    const { reply, shown, noted } = writer();
    reply.toolCall({ tool_name: "read", input: {} }, "warn");
    reply.chunk({ text: "hm", content_type: "thinking" });
    reply.streamEnd(ended);
    expect(shown()).toBe(" │ → read\n │\n │ ◌ Thinking\n │   hm\n");
    expect(noted()).toBe("opus · in 1 · out 2 · 0ms, first token 0ms\n");
    reply.reset();
    reply.chunk({ text: "cut", content_type: "text" });
    reply.streamEnd({ ...ended, metadata: { ...ended.metadata, tokens: { input: 1200, output: 34, cache_read: 1000, cache_write: 0 } }, finish_reason: "max_tokens" });
    expect(shown().endsWith("cut\n")).toBe(true);
    expect(noted()).toEndWith("opus · in 1.2K · out 34 · cache read 1.0K · 0ms, first token 0ms\nwarning: the reply reached max_output_tokens and stops mid-sentence\n");
  });

  test("a round that ends mid-line closes the line, so the next round's tool is set off by one blank line", () => {
    const { reply, shown, noted } = writer();
    reply.chunk({ text: "Looking", content_type: "text" });
    reply.streamEnd({ ...ended, finish_reason: "tool_use", metadata: { ...ended.metadata, tokens: { input: 1, output: 2, cache_read: 1, cache_write: 1 } } });
    reply.toolCall({ tool_name: "read", input: {} }, "warn");
    expect(shown()).toBe("Looking\n\n │ → read\n");
    expect(noted()).toBe("opus · in 1 · out 2 · cache read 1 · cache write 1 · 0ms, first token 0ms\n");
  });

  test("reasoning is shown a line at a time as each line settles", () => {
    const { reply, shown } = writer();
    reply.chunk({ text: "one\ntw", content_type: "thinking" });
    expect(shown()).toBe(" │ ◌ Thinking\n │   one\n");
    reply.chunk({ text: "o\n", content_type: "thinking" });
    expect(shown()).toBe(" │ ◌ Thinking\n │   one\n");
    reply.chunk({ text: "three", content_type: "thinking" });
    expect(shown()).toBe(" │ ◌ Thinking\n │   one\n │   two\n");
  });

  test("a reset forgets the last reply's line, blocks and unfinished reasoning", () => {
    const { reply, shown } = writer();
    reply.chunk({ text: "one\ntw", content_type: "thinking" });
    reply.chunk({ text: "Hi", content_type: "text" });
    const before = shown();
    reply.reset();
    reply.chunk({ text: "x\ny", content_type: "thinking" });
    reply.reset();
    reply.toolCall({ tool_name: "read", input: {} }, "warn");
    reply.chunk({ text: "z\nw", content_type: "thinking" });
    expect(shown().slice(before.length)).toBe(" │ ◌ Thinking\n │   x\n │ → read\n │\n │ ◌ Thinking\n │   z\n");
  });

  test("a reset in the middle of reasoning starts the next reply's reasoning from its first line", () => {
    const { reply, shown } = writer();
    reply.chunk({ text: "x\ny", content_type: "thinking" });
    reply.reset();
    reply.chunk({ text: "p\nq", content_type: "thinking" });
    expect(shown()).toBe(" │ ◌ Thinking\n │   x\n │ ◌ Thinking\n │   p\n");
  });

  test("an empty text chunk leaves the line as it was", () => {
    const { reply, shown } = writer();
    reply.chunk({ text: "Line\n", content_type: "text" });
    reply.chunk({ text: "", content_type: "text" });
    reply.toolResult({ output: "ok", is_error: false }, "good");
    expect(shown()).toBe("Line\n\n │ ✓ result\n │   ok\n");
  });

  test("a followed message and reply start name their speaker", () => {
    expect(followedMessage({ ...PLAIN, decorated: false }, {}, { role: "user", content: "hi", timestamp: "bad" }, "ada")).toBe("you []:\nhi\n\n");
    expect(followedReplyStart({ ...PLAIN, decorated: false }, "ada", new Date("2026-11-23T10:04:00Z"))).toBe("ada [10:04]:\n");
    expect(followedReplyStart(PLAIN, "ada", new Date("2026-11-23T10:04:00Z"))).toBe(`── ada · 10:04 ${"─".repeat(65)}\n`);
  });

  test("a message's words are its non-empty text blocks, or else its content", () => {
    expect(messageWords({ content: "x", content_blocks: [{ type: "text", text: "" }, { type: "thinking", thinking: "t", signature: "" }, { type: "text", text: "y" }] })).toBe("y\n");
    expect(messageWords({ content: "x", content_blocks: [] })).toBe("x\n");
  });
});
