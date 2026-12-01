import { afterEach, describe, expect, test } from "bun:test";

import { preview, renderCommandOutput } from "../src/connections/matrix/render.ts";
import { startBridge, stopStartedBridges, textEvent } from "./support/matrix.ts";

const ROOM = "!room:example.org";

afterEach(async () => {
  await stopStartedBridges();
});

function lines(...shown: string[]): string {
  return shown.join("\n");
}

describe("command output the bridge has no layout for", () => {
  test("is shown as the command's name and its output as indented JSON", () => {
    expect(renderCommandOutput("usage", { total: 1, by_model: { opus: 2 } })).toBe(
      lines("**usage**", "```json", "{", '  "total": 1,', '  "by_model": {', '    "opus": 2', "  }", "}", "```"),
    );
  });

  test("is shown as plain text when it can't be written as JSON, and as undefined when there is none", () => {
    expect([renderCommandOutput("count", 10n), renderCommandOutput("edit", undefined)]).toEqual([
      "**count**\n```json\n10\n```",
      "**edit**\n```json\nundefined\n```",
    ]);
  });

  test("includes output with a layout that isn't an object, or lacks what the layout needs", () => {
    expect([
      renderCommandOutput("status", null),
      renderCommandOutput("status", ["ada"]),
      renderCommandOutput("status", { character: 5 }),
    ]).toEqual([
      "**status**\n```json\nnull\n```",
      '**status**\n```json\n[\n  "ada"\n]\n```',
      '**status**\n```json\n{\n  "character": 5\n}\n```',
    ]);
  });
});

describe("status shown in a room", () => {
  test("names the character, its model, turns, token counts and autonomy", () => {
    const data = {
      character: "ada",
      active_model: "anthropic:claude-opus",
      turn_count: 12,
      tokens: { input: 1200, output: 340, cache_read: 900, cache_write: 15 },
      autonomy: { state: "running", mode: "auto" },
    };
    expect(renderCommandOutput("status", data)).toBe(
      lines(
        "**ada** — status",
        "- model: `anthropic:claude-opus`",
        "- turns: 12",
        "- conversation tokens: 1200 in / 340 out (cache 900 read / 15 write)",
        "- autonomy: running",
      ),
    );
  });

  test("leaves out what the daemon didn't send, counts missing token kinds as none, and falls back to the autonomy mode", () => {
    expect([
      renderCommandOutput("status", { character: "ada" }),
      renderCommandOutput("status", { character: "ada", tokens: { input: 5 }, autonomy: { mode: "manual" } }),
      renderCommandOutput("status", { character: "ada", autonomy: {} }),
    ]).toEqual([
      "**ada** — status",
      "**ada** — status\n- conversation tokens: 5 in / 0 out (cache 0 read / 0 write)\n- autonomy: manual",
      "**ada** — status",
    ]);
  });

  test("leaves out a model, turns, tokens or autonomy of the wrong kind", () => {
    expect([
      renderCommandOutput("status", { character: "ada", active_model: 7, turn_count: "12", tokens: [1, 2], autonomy: null }),
      renderCommandOutput("status", { character: "ada", turn_count: Number.NaN, tokens: null }),
      renderCommandOutput("status", { character: "ada", turn_count: Number.POSITIVE_INFINITY }),
    ]).toEqual(["**ada** — status", "**ada** — status", "**ada** — status"]);
  });
});

describe("characters shown in a room", () => {
  test("are listed by name, with their description when they have one", () => {
    const characters = [{ name: "ada", description: "a mathematician" }, { name: "bee", description: "" }, { name: "cy" }];
    expect([
      renderCommandOutput("list_characters", { characters }),
      renderCommandOutput("list_characters", { characters: [] }),
    ]).toEqual(["**Characters**\n- **ada** — a mathematician\n- **bee**\n- **cy**", "**Characters**"]);
  });

  test("fall back to JSON when the list is missing or holds something that isn't a named character", () => {
    expect([
      renderCommandOutput("list_characters", {}),
      renderCommandOutput("list_characters", { characters: [null] }),
      renderCommandOutput("list_characters", { characters: [{ description: "x" }] }),
    ]).toEqual([
      "**list_characters**\n```json\n{}\n```",
      '**list_characters**\n```json\n{\n  "characters": [\n    null\n  ]\n}\n```',
      '**list_characters**\n```json\n{\n  "characters": [\n    {\n      "description": "x"\n    }\n  ]\n}\n```',
    ]);
  });
});

describe("models shown in a room", () => {
  test("are listed by provider, marking favourites, the active one and hidden ones, and saying how many are hidden", () => {
    const data = {
      active: "anthropic:claude-opus",
      models: {
        anthropic: [
          { qualified_name: "anthropic:claude-opus", name: "claude-opus", favorite: true },
          { qualified_name: "anthropic:claude-haiku", name: "claude-haiku", favorite: false, hidden: true },
        ],
        local: [{ name: "llama", hidden: false }],
      },
      hidden_count: 2,
    };
    expect(renderCommandOutput("list_models", data)).toBe(
      lines(
        "**Models**",
        "- ★ **●** `anthropic:claude-opus` (anthropic)",
        "- `anthropic:claude-haiku` (anthropic) _hidden_",
        "- `llama` (local)",
        "",
        "_2 hidden — `!model all` to include._",
      ),
    );
  });

  test("mark the active model when the daemon names it by its short name", () => {
    const models = { local: [{ qualified_name: "local:llama", name: "llama" }, { qualified_name: "local:qwen", name: "qwen" }] };
    expect(renderCommandOutput("list_models", { active: "llama", models })).toBe(
      "**Models**\n- **●** `local:llama` (local)\n- `local:qwen` (local)",
    );
  });

  test("say how many are hidden only when some are and they weren't asked for", () => {
    const models = { local: [{ name: "llama" }] };
    expect([
      renderCommandOutput("list_models", { models, hidden_count: 1 }),
      renderCommandOutput("list_models", { models, hidden_count: 0 }),
      renderCommandOutput("list_models", { models, hidden_count: 3, include_hidden: true }),
      renderCommandOutput("list_models", { models }),
      renderCommandOutput("list_models", { models: {}, hidden_count: 1, include_hidden: false }),
    ]).toEqual([
      "**Models**\n- `llama` (local)\n\n_1 hidden — `!model all` to include._",
      "**Models**\n- `llama` (local)",
      "**Models**\n- `llama` (local)",
      "**Models**\n- `llama` (local)",
      "**Models**\n\n_1 hidden — `!model all` to include._",
    ]);
  });

  test("fall back to JSON unless they are grouped by provider into lists of named models", () => {
    expect([
      renderCommandOutput("list_models", { models: [] }),
      renderCommandOutput("list_models", { models: { local: null } }),
      renderCommandOutput("list_models", { models: { local: [null] } }),
      renderCommandOutput("list_models", { models: { local: [{ favorite: true }] } }),
    ]).toEqual([
      '**list_models**\n```json\n{\n  "models": []\n}\n```',
      '**list_models**\n```json\n{\n  "models": {\n    "local": null\n  }\n}\n```',
      '**list_models**\n```json\n{\n  "models": {\n    "local": [\n      null\n    ]\n  }\n}\n```',
      '**list_models**\n```json\n{\n  "models": {\n    "local": [\n      {\n        "favorite": true\n      }\n    ]\n  }\n}\n```',
    ]);
  });
});

describe("the sampler shown in a room", () => {
  test("lists each setting in effect for the model, with where it was set", () => {
    const data = {
      model: "anthropic:claude-opus",
      effective_sampler: { temperature: 0.7, top_p: null, max_tokens: 1024, stop: ["END"], thinking: true, effort: "high" },
      scopes: { temperature: "character", max_tokens: null, effort: "global" },
    };
    expect(renderCommandOutput("model_settings", data)).toBe(
      lines(
        "**Sampler** — `anthropic:claude-opus`",
        "- temperature: `0.7` _(character)_",
        "- max_tokens: `1024`",
        '- stop: `["END"]`',
        "- thinking: `true`",
        "- effort: `high` _(global)_",
      ),
    );
  });

  test("shows the settings alone without scopes, and says all defaults when nothing is set", () => {
    expect([
      renderCommandOutput("model_settings", { model: "local:llama", effective_sampler: { temperature: 1 } }),
      renderCommandOutput("model_settings", { model: "local:llama", effective_sampler: { temperature: null, top_k: undefined } }),
      renderCommandOutput("model_settings", { model: "local:llama", effective_sampler: {} }),
    ]).toEqual([
      "**Sampler** — `local:llama`\n- temperature: `1`",
      "**Sampler** — `local:llama`\n_all defaults_",
      "**Sampler** — `local:llama`\n_all defaults_",
    ]);
  });

  test("falls back to JSON without a model or without settings", () => {
    expect([
      renderCommandOutput("model_settings", { effective_sampler: {} }),
      renderCommandOutput("model_settings", { model: "m" }),
    ]).toEqual([
      '**model_settings**\n```json\n{\n  "effective_sampler": {}\n}\n```',
      '**model_settings**\n```json\n{\n  "model": "m"\n}\n```',
    ]);
  });
});

describe("alternatives shown in a room", () => {
  test("are listed by position, marking the one shown, each on one line of at most 160 characters", () => {
    const data = {
      alt_count: 7,
      alternatives: [
        { position: 1, content: "first\ntry", active: false },
        { position: 2, content: "second", active: true },
        { position: 3, content: "x".repeat(160) },
        { position: 4, content: "y".repeat(161) },
        { position: 5 },
      ],
    };
    expect(renderCommandOutput("list_alternatives", data)).toBe(
      lines(
        "**Alternate responses** (7) — switch with `!alt <n>` or ◀ ▶ reactions",
        "· 1. first try",
        "**▶** 2. second",
        `· 3. ${"x".repeat(160)}`,
        `· 4. ${"y".repeat(160)}…`,
        "· 5. ",
      ),
    );
  });

  test("are counted from the list when the daemon sends no count", () => {
    expect(renderCommandOutput("list_alternatives", { alternatives: [{ position: 1, content: "only" }] })).toBe(
      "**Alternate responses** (1) — switch with `!alt <n>` or ◀ ▶ reactions\n· 1. only",
    );
  });

  test("fall back to JSON when the list is missing or holds something without a position", () => {
    expect([
      renderCommandOutput("list_alternatives", {}),
      renderCommandOutput("list_alternatives", { alternatives: [null] }),
      renderCommandOutput("list_alternatives", { alternatives: [{ content: "x" }] }),
    ]).toEqual([
      "**list_alternatives**\n```json\n{}\n```",
      '**list_alternatives**\n```json\n{\n  "alternatives": [\n    null\n  ]\n}\n```',
      '**list_alternatives**\n```json\n{\n  "alternatives": [\n    {\n      "content": "x"\n    }\n  ]\n}\n```',
    ]);
  });

  test("switching to one shows its position, the count and its whole text", () => {
    expect(renderCommandOutput("alt", { position: 2, alt_count: 3, content: "the second\nreply" })).toBe(
      "Switched to alternative 2/3:\n\nthe second\nreply",
    );
  });

  test("a switch missing its position, count or text falls back to JSON", () => {
    expect([
      renderCommandOutput("alt", { alt_count: 3, content: "c" }),
      renderCommandOutput("alt", { position: 2, content: "c" }),
      renderCommandOutput("alt", { position: 2, alt_count: 3 }),
    ]).toEqual([
      '**alt**\n```json\n{\n  "alt_count": 3,\n  "content": "c"\n}\n```',
      '**alt**\n```json\n{\n  "position": 2,\n  "content": "c"\n}\n```',
      '**alt**\n```json\n{\n  "position": 2,\n  "alt_count": 3\n}\n```',
    ]);
  });
});

describe("memory matches shown in a room", () => {
  test("show each match's file, path or title and its text, each on one line of at most 200 characters", () => {
    const data = {
      query: "cats",
      results: [
        "a plain note\non two lines",
        { file: "notes/cats.md", snippet: "Cats sleep a lot." },
        { path: "journal/may.md", content: "Saw a cat." },
        { title: "Pets", text: "One cat, no dogs." },
        { text: "unlabelled" },
        "s".repeat(200),
        "t".repeat(201),
        { file: "long.md", snippet: "u".repeat(201) },
        { snippet: "v".repeat(201) },
      ],
    };
    expect(renderCommandOutput("memory", data)).toBe(
      lines(
        "**Memory matches** — _cats_",
        "- a plain note on two lines",
        "- **notes/cats.md** — Cats sleep a lot.",
        "- **journal/may.md** — Saw a cat.",
        "- **Pets** — One cat, no dogs.",
        "- unlabelled",
        `- ${"s".repeat(200)}`,
        `- ${"t".repeat(200)}…`,
        `- **long.md** — ${"u".repeat(200)}…`,
        `- ${"v".repeat(200)}…`,
      ),
    );
  });

  test("a search with one match lists it, and one with none says so, naming the query", () => {
    expect([
      renderCommandOutput("memory", { query: "dogs", results: ["one dog"] }),
      renderCommandOutput("memory", { query: "dogs", results: [] }),
      renderCommandOutput("memory", { results: [] }),
    ]).toEqual(["**Memory matches** — _dogs_\n- one dog", "No memory matches for _dogs_.", "No memory matches for _memory_."]);
  });

  test("fall back to JSON when the results are missing or hold a match without text", () => {
    expect([
      renderCommandOutput("memory", {}),
      renderCommandOutput("memory", { results: [null] }),
      renderCommandOutput("memory", { results: [{ file: "f.md" }] }),
    ]).toEqual([
      "**memory**\n```json\n{}\n```",
      '**memory**\n```json\n{\n  "results": [\n    null\n  ]\n}\n```',
      '**memory**\n```json\n{\n  "results": [\n    {\n      "file": "f.md"\n    }\n  ]\n}\n```',
    ]);
  });
});

describe("recent messages shown in a room", () => {
  test("show who said each, on one line of at most 160 characters, for the log and for a page of history", () => {
    const data = {
      messages: [
        { role: "user", content: "hi\nthere" },
        { role: "assistant", content: "hello" },
        { role: "system", content: "note" },
        { role: "tool", content: "ran" },
        { content: "orphan" },
        { role: "user" },
        { role: "assistant", content: "z".repeat(161) },
      ],
    };
    const expected = lines(
      "**Recent messages** (7)",
      "- 👤 hi there",
      "- 🤖 hello",
      "- ⚙️ note",
      "- tool ran",
      "- ? orphan",
      "- 👤 ",
      `- 🤖 ${"z".repeat(160)}…`,
    );
    expect([renderCommandOutput("log", data), renderCommandOutput("history_page", data)]).toEqual([expected, expected]);
  });

  test("a log of one message counts it, and an empty one says there are none", () => {
    expect([
      renderCommandOutput("log", { messages: [{ role: "user", content: "hi" }] }),
      renderCommandOutput("log", { messages: [] }),
    ]).toEqual(["**Recent messages** (1)\n- 👤 hi", "_No messages._"]);
  });

  test("fall back to JSON when the messages are missing or hold something that isn't a message", () => {
    expect([renderCommandOutput("log", {}), renderCommandOutput("history_page", { messages: [null] })]).toEqual([
      "**log**\n```json\n{}\n```",
      '**history_page**\n```json\n{\n  "messages": [\n    null\n  ]\n}\n```',
    ]);
  });
});

describe("previews of long text", () => {
  test("put everything on one line and cut it at the given number of characters, counting an emoji as one", () => {
    expect([
      preview("line one\nline two", 20),
      preview("abc", 3),
      preview("abcd", 3),
      preview("😀😀😀", 2),
      preview("", 0),
    ]).toEqual(["line one line two", "abc", "abc…", "😀😀…", ""]);
  });
});

describe("the daemon's answers to commands typed in a room", () => {
  test("are shown in the room laid out for reading", async () => {
    const { bot, daemon } = await startBridge({ bound: [[ROOM, "ada"]] });
    await bot.hear(textEvent(ROOM, "!model"));
    await bot.hear(textEvent(ROOM, "!log 2"));
    const session = daemon.session("ada");
    const models = { local: [{ qualified_name: "local:llama", name: "llama" }] };
    await session.say({
      type: "command_output",
      rid: "matrix-1",
      name: "list_models",
      data: { active: "local:llama", models, hidden_count: 2, include_hidden: false },
    });
    const messages = [{ role: "user", content: "hi" }, { role: "assistant", content: "hello\nagain" }];
    await session.say({ type: "command_output", rid: "matrix-2", name: "log", data: { messages } });
    expect(bot.notices(ROOM)).toEqual([
      "**Models**\n- **●** `local:llama` (local)\n\n_2 hidden — `!model all` to include._",
      "**Recent messages** (2)\n- 👤 hi\n- 🤖 hello again",
    ]);
  });

  test("are shown as JSON when the bridge has no layout for them", async () => {
    const { bot, daemon } = await startBridge({ bound: [[ROOM, "ada"]] });
    await bot.hear(textEvent(ROOM, "!usage"));
    await daemon.session("ada").say({ type: "command_output", rid: "matrix-1", name: "usage", data: { cost: 0.5 } });
    expect(bot.notices(ROOM)).toEqual(['**usage**\n```json\n{\n  "cost": 0.5\n}\n```']);
  });
});
