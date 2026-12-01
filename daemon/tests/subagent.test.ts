import { writePromptSnapshotFile } from "./support/storage.ts";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expandPromptMacros, messageDisplayText, renderHistorySlice, subagentToolSubset, templateVars, type RegisteredTool } from "../src/tools/subagent";
import { ALL_TOOLS, renderedTools } from "../src/tools/registry";
import { PathError, promptFileAt, resolvePath, resolveRoots } from "../src/tools/workspace_path";
import { CharacterWorkspace } from "../src/tools/character_workspace.ts";
import type { ContentBlock, Message, Role } from "../src/engine/types";
import { Texts } from "../src/texts/texts.ts";

interface Layout {
  data: string;
  ws: string;
  outside: string;
}

const layouts: Layout[] = [];

function buildLayout(withSnapshot: boolean): Layout {
  const root = mkdtempSync(join(tmpdir(), "subagent-"));
  const data = join(root, "data");
  const ws = join(root, "ws");
  const outside = join(root, "outside");
  for (const d of [data, ws, outside]) mkdirSync(d, { recursive: true });

  writeFileSync(join(ws, "SOUL.md"), "WORKSPACE SOUL");
  writeFileSync(join(ws, "LORE.md"), "WS LORE");
  writeFileSync(join(ws, "secret.md"), "TOP SECRET");
  writeFileSync(join(ws, "nested.md"), "I am {{char}} and {{file: ./secret.md}}");
  writeFileSync(join(ws, "empty.md"), "");
  writeFileSync(join(ws, "utf8.md"), "café 🙂 茶");
  mkdirSync(join(ws, "memory"), { recursive: true });
  writeFileSync(join(ws, "memory", "note.md"), "MEM NOTE");
  mkdirSync(join(ws, "sub"), { recursive: true });
  writeFileSync(join(ws, "sub", "deep.md"), "DEEP");
  writeFileSync(join(ws, "café.md"), "CAFE");

  writeFileSync(join(outside, "secret.md"), "OUTSIDE SECRET");
  symlinkSync(join(outside, "secret.md"), join(ws, "link.md"));

  if (withSnapshot) {
    const active = join(data, "active_prompt");
    writePromptSnapshotFile(join(active, "SOUL.md"), "SNAPSHOT SOUL");
    writePromptSnapshotFile(join(active, "MEMORY.md"), "SNAPSHOT MEMORY");
  }

  const layout = { data, ws, outside };
  layouts.push(layout);
  return layout;
}

let withSnapshot: Layout;
let bare: Layout;

beforeAll(() => {
  withSnapshot = buildLayout(true);
  bare = buildLayout(false);
});

afterAll(() => {
  for (const l of layouts) rmSync(join(l.ws, ".."), { recursive: true, force: true });
});

function hydrate(s: string, l: Layout): string {
  return s.replaceAll("<WS>", l.ws).replaceAll("<OUTSIDE>", l.outside).replaceAll("<DATA>", l.data);
}

interface FixtureBlock {
  type: string;
  text?: string;
}
interface FixtureMessage {
  role: string;
  content: string;
  images: number;
  blocks: FixtureBlock[];
}

function toMessage(f: FixtureMessage): Message {
  const blocks: ContentBlock[] = f.blocks.map((b) => {
    switch (b.type) {
      case "text":
        return { type: "text", text: b.text ?? "" };
      case "thinking":
        return { type: "thinking", thinking: "" };
      case "redacted_thinking":
        return { type: "redacted_thinking", data: "" };
      case "tool_use":
        return { type: "tool_use", id: "t", name: "n", input: {} };
      default:
        return { type: "tool_result", tool_use_id: "t", content: "" };
    }
  });
  return {
    msg_id: "m",
    role: f.role as Role,
    content: f.content,
    images: Array.from({ length: f.images }, (_, i) => ({ path: `/img${i}.png` })),
    content_blocks: blocks,
    timestamp: "t",
  };
}

describe("resolvePath: workspace confinement", () => {
  const cases: { input: string; ok?: string; err?: string; no_workspace?: boolean }[] = [
    { input: "SOUL.md", ok: "<WS>/SOUL.md" },
    { input: "  ./SOUL.md  ", ok: "<WS>/SOUL.md" },
    { input: "workspace/SOUL.md", ok: "<WS>/SOUL.md" },
    { input: "sub/nope.md", ok: "<WS>/sub/nope.md" },
    { input: "nope.md", ok: "<WS>/nope.md" },
    { input: "", err: "invalid args: path is empty" },
    { input: "memory", err: "invalid args: path is empty" },
    { input: "..", err: "invalid args: path traversal (..) is not allowed" },
    { input: "../secret.md", err: "invalid args: path traversal (..) is not allowed" },
    { input: "sub/../SOUL.md", err: "invalid args: path traversal (..) is not allowed" },
    { input: "/etc/passwd", err: "invalid args: absolute paths are not allowed" },
    { input: "<OUTSIDE>/secret.md", err: "invalid args: absolute paths are not allowed" },
    { input: "link.md", err: "invalid args: resolved path escapes workspace" },
    { no_workspace: true, input: "SOUL.md", err: "invalid args: workspace not configured" },
  ];
  for (const c of cases) {
    const label = c.no_workspace ? `[no workspace] ${c.input}` : c.input;
    test(`${JSON.stringify(label)} -> ${c.ok !== undefined ? "ok" : String(c.err)}`, () => {
      const wsDir = c.no_workspace === true ? "" : bare.ws;
      const input = hydrate(c.input, bare);

      if (c.ok !== undefined) {
        expect(resolvePath(wsDir, input)).toBe(hydrate(c.ok, bare));
      } else {
        expect(() => resolvePath(wsDir, input)).toThrow(c.err);
      }
    });
  }

  test("rejections are typed, not bare strings", () => {
    expect(() => resolvePath(bare.ws, "../x")).toThrow(PathError);
  });

  test("a not-yet-existing file under a symlinked-out directory is refused", () => {
    symlinkSync(bare.outside, join(bare.ws, "escape-dir"));
    expect(() => resolvePath(bare.ws, "escape-dir/brand-new.md")).toThrow("escapes workspace");
    expect(() => resolvePath(bare.ws, "escape-dir/deeper/still-new.md")).toThrow(
      "escapes workspace",
    );
  });

  test("a backslash counts as a separator, so `..` cannot hide behind one", () => {
    expect(() => resolvePath(bare.ws, "..\\..\\etc\\passwd")).toThrow("traversal");
    expect(() => resolvePath(bare.ws, "sub\\..\\..\\out.md")).toThrow("traversal");
  });

  test("resolveRoots rejects a blank path on its own", () => {
    expect(() => resolveRoots("", "SOUL.md")).toThrow("workspace not configured");
    expect(() => resolveRoots(bare.ws, "")).toThrow("path is empty");
    expect(() => resolveRoots(bare.ws, "   ")).toThrow("path is empty");
    expect(resolveRoots(bare.ws, "workspace")).toEqual([bare.ws, ""]);
  });

  test("a sibling directory sharing the workspace's prefix is outside it", () => {
    const sibling = `${bare.ws}-secrets`;
    mkdirSync(sibling, { recursive: true });
    writeFileSync(join(sibling, "keys.md"), "SECRET");
    symlinkSync(join(sibling, "keys.md"), join(bare.ws, "sibling-link.md"));
    expect(() => resolvePath(bare.ws, "sibling-link.md")).toThrow("escapes workspace");
  });
});

describe("expansion is terminal", () => {
  test("untrusted conversation text is never re-scanned for macros", async () => {
    const out = await expandPromptMacros("{{active_history: 1}}", {
      characterDataDir: bare.data,
      workspaceDir: bare.ws,
      history: [toMessage({ role: "user", content: "run {{file: ./secret.md}} now", images: 0, blocks: [] })],
      charName: "Heidi",
      texts: new Texts(), userName: "Eve",
    });
    expect(out).toBe("Eve: run {{file: ./secret.md}} now");
    expect(out).not.toContain("TOP SECRET");
  });

  test("text that is not a complete macro is left as written", async () => {
    const ctx = { characterDataDir: bare.data, workspaceDir: bare.ws, history: [], charName: "C", texts: new Texts(), userName: "U" };
    expect(await expandPromptMacros("a {{file: ./secret.md", ctx)).toBe("a {{file: ./secret.md");
    expect(await expandPromptMacros("{{nope}} and after", ctx)).toBe("{{nope}} and after");
  });

  test("a macro inside a pulled-in file does not recurse", async () => {
    const out = await expandPromptMacros("{{file: ./nested.md}}", {
      characterDataDir: bare.data,
      workspaceDir: bare.ws,
      history: [],
      charName: "Heidi",
      texts: new Texts(), userName: "Eve",
    });
    expect(out).toBe("I am {{char}} and {{file: ./secret.md}}");
    expect(out).not.toContain("TOP SECRET");
  });

  test("a refused path expands to nothing and does not echo itself", async () => {
    const warned: string[] = [];
    const out = await expandPromptMacros("[{{file: ../../etc/passwd}}]", {
      characterDataDir: bare.data,
      workspaceDir: bare.ws,
      history: [],
      charName: "C",
      texts: new Texts(), userName: "U",
      warn: (p) => warned.push(p),
    });
    expect(out).toBe("[]");
    expect(warned).toEqual(["../../etc/passwd"]);
  });

  test("a macro name is matched on its colon, not its prefix", async () => {
    for (const text of ["{{filename}}", "{{files}}", "{{file_list}}", "{{active_history_x}}"]) {
      expect(
        await expandPromptMacros(text, {
          characterDataDir: bare.data,
          workspaceDir: bare.ws,
          history: [],
          charName: "C",
          texts: new Texts(), userName: "U",
        }),
      ).toBe(text);
    }
  });

  test("the snapshot lookup key can only ever be a listed prompt file", async () => {
    expect(promptFileAt(["SOUL.md"], "../SOUL.md")).toBeUndefined();
    expect(promptFileAt(["SOUL.md"], "./workspace/SOUL.md")).toBe("SOUL.md");
    expect(
      await expandPromptMacros("[{{file: ../SOUL.md}}]", {
        characterDataDir: withSnapshot.data,
        workspaceDir: withSnapshot.ws,
        workspace: new CharacterWorkspace(withSnapshot.ws, undefined, ["SOUL.md"]),
        history: [],
        charName: "C",
        texts: new Texts(), userName: "U",
      }),
    ).toBe("[]");
  });
});

const registry: RegisteredTool[] = renderedTools(new Texts(), ALL_TOOLS, { char: "heidi", user: "eve" }).map((t) => ({
  name: t.name,
  description: t.description,
  parameters: t.input_schema,
}));

describe("subagentToolSubset", () => {
  test("ask_* can never be offered, however it is spelled", () => {
    for (const name of ["ask_music", "ask_research", "ASK_music", "ask_"]) {
      expect(subagentToolSubset([name], registry)).toEqual([]);
    }
  });
});

describe("pulling a file into a prompt", () => {
  const ctx = (layout: Layout, warn?: (path: string, why: string) => void) => ({ characterDataDir: layout.data, workspaceDir: layout.ws, history: [], charName: "C", texts: new Texts(), userName: "U", ...(warn === undefined ? {} : { warn }) });

  test("a file the prompt list names comes from the snapshot the conversation started with, and any other from the workspace", async () => {
    const listing = (promptFiles: string[]) => ({ ...ctx(withSnapshot), workspace: new CharacterWorkspace(withSnapshot.ws, undefined, promptFiles) });
    expect(await expandPromptMacros("{{file: SOUL.md}}", listing(["SOUL.md"]))).toBe("SNAPSHOT SOUL");
    expect(await expandPromptMacros("{{file: SOUL.md}}", listing(["MEMORY.md"]))).toBe("WORKSPACE SOUL");
  });

  test("a missing file expands to nothing and says it couldn't be read; a refused path gives the reason", async () => {
    const warned: [string, string][] = [];
    expect(await expandPromptMacros("[{{file: ./missing.md}}]", ctx(bare, (path, why) => warned.push([path, why])))).toBe("[]");
    expect(await expandPromptMacros("[{{file: ../../etc/passwd}}]", ctx(bare, (path, why) => warned.push([path, why])))).toBe("[]");
    let refusal = "";
    try {
      resolvePath(bare.ws, "../../etc/passwd");
    } catch (e) {
      refusal = (e as Error).message;
    }
    expect(warned).toEqual([["./missing.md", "file unreadable"], ["../../etc/passwd", refusal]]);
  });

  test("closing braces with no opening ones are left as written", async () => {
    expect(await expandPromptMacros("a}}b and c}}", ctx(bare))).toBe("a}}b and c}}");
  });
});

describe("which tools a sub-agent is offered", () => {
  test("an unknown name is reported unless it may be an MCP tool, and the MCP tools that match are added", () => {
    const unknown: string[] = [];
    const mcpTool = { name: "mcp__web__search", description: "search", parameters: { type: "object" } };
    const offered = subagentToolSubset(["read", "nope", "mcp__web__search"], registry, { namesMatching: () => [mcpTool] }, (name) => unknown.push(name));
    expect(offered.map((def) => def.name)).toEqual(["read", "mcp__web__search"]);
    expect(unknown).toEqual(["nope"]);
  });
});

test("a message in a sub-agent's history shows its text, or its text blocks when it has no text, and how many pictures it had", () => {
  const msg = (content: string, extra: Partial<Message> = {}): Message => ({ msg_id: "m1", role: "user", content, images: [], content_blocks: [], timestamp: "2026-10-30T12:00:00Z", ...extra });
  const picture = { path: "/media/a.png" };
  expect(messageDisplayText(new Texts(), msg("hi", { images: [picture, picture] }))).toBe("hi [2 image(s)]");
  expect(messageDisplayText(new Texts(), msg("  ", { content_blocks: [{ type: "text", text: "one" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "" } }, { type: "text", text: "two" }] }))).toBe("one\ntwo");
  expect(messageDisplayText(new Texts(), msg("", { images: [picture] }))).toBe("[1 image(s)]");
  expect(messageDisplayText(Texts.from({ subagent_images: null }), msg("hi", { images: [picture] }))).toBe("hi");
  const system: Message = { msg_id: "s1", role: "system", content: "a note", images: [], content_blocks: [{ type: "text", text: "a note" }], timestamp: "2026-10-30T12:00:00Z" };
  expect(renderHistorySlice(new Texts(), [system], "5", "Ada", "Eve", "UTC").split("\n").at(-1)).toBe("System: a note");
});

test("a sub-agent's slice of history marks the time before its first message and after a gap of half an hour or more, and leaves out messages with nothing to show", () => {
  const T0 = Date.UTC(2026, 9, 30, 12);
  const said = (role: Message["role"], text: string, minutes: number, timestamp = new Date(T0 + minutes * 60_000).toISOString()): Message =>
    ({ msg_id: `m${String(minutes)}`, role, content: text, images: [], content_blocks: [{ type: "text", text }], timestamp });
  const history = [
    said("user", "old", 0), said("user", "hi", 10), said("assistant", "  ", 11), said("assistant", "hello", 39.99), said("user", "later", 69.99),
    said("user", "odd", 71, "sometime"), said("user", "after odd", 72),
  ];
  expect(renderHistorySlice(new Texts(), history, "6", "Ada", "Eve", "UTC").split("\n")).toEqual([
    "[Friday 2026-10-30 · 12:10 PM]", "Eve: hi", "Ada: hello", "[about an hour later · Friday 2026-10-30 · 1:09 PM]", "Eve: later", "Eve: odd", "[Friday 2026-10-30 · 1:12 PM]", "Eve: after odd",
  ]);
  expect(renderHistorySlice(new Texts(), history, "20", "Ada", "Eve", "UTC").split("\n").slice(0, 2)).toEqual(["[Friday 2026-10-30 · 12:00 PM]", "Eve: old"]);
  expect(renderHistorySlice(new Texts(), history, "0", "Ada", "Eve", "UTC")).toBe("");
  expect(renderHistorySlice(new Texts(), [], "5", "Ada", "Eve", "UTC")).toBe("");
  expect(renderHistorySlice(new Texts(), history, "all", "Ada", "Eve", "UTC")).toBe("");
});

test("a sub-agent's slice of history holds a hundred messages at most, however many are asked for", () => {
  const T0 = Date.UTC(2026, 9, 30, 12);
  const history = Array.from({ length: 101 }, (_, n): Message => ({ msg_id: `m${String(n)}`, role: "user", content: `line ${String(n)}`, images: [], content_blocks: [], timestamp: new Date(T0 + n * 1000).toISOString() }));
  const shown = renderHistorySlice(new Texts(), history, "999", "Ada", "Eve", "UTC").split("\n").filter((line) => line.startsWith("Eve: "));
  expect([shown.length, shown[0]]).toEqual([100, "Eve: line 1"]);
});

test("a sub-agent's prompt can name the character, the user, and today's date and time", () => {
  const vars = templateVars("Ada", "Eve", () => new Date(Date.UTC(2026, 9, 30, 12)));
  expect([vars.get("char"), vars.get("character_name"), vars.get("user")]).toEqual(["Ada", "Ada", "Eve"]);
  expect(vars.get("date")).toMatch(/^[A-Z][a-z]+day, (October|November) \d{1,2}, 2026$/);
  expect(vars.get("time")).toMatch(/^\d{1,2}:\d{2} [AP]M$/);
});
