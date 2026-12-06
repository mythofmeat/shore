import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { Screen } from "../src/cli/drawing.ts";
import { threadFacts, threadList, threadNote, threadPrompt } from "../src/cli/threads.ts";
import type { ThreadPromptView, ThreadView } from "../src/protocol/operations.ts";
import { output, standIn, type Call, type Serving, type StandIn } from "./support/cli_stand_in.ts";

const running: StandIn[] = [];
const PLAIN: Screen = { coloured: false, decorated: false, width: 80 };
const ESC = String.fromCharCode(27);

afterEach(async () => {
  await Promise.all(running.splice(0).map((daemon) => daemon.stop()));
});

function answering(data: (call: Call) => unknown, serving: Serving = {}): StandIn {
  const daemon = standIn((call) => output(call, data(call)), serving);
  running.push(daemon);
  return daemon;
}

function save(daemon: StandIn, file: string, value: string): void {
  const path = join(daemon.env["SHORE_DATA_DIR"] ?? "", file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, value);
}

function saved(daemon: StandIn, file: string): string | undefined {
  const path = join(daemon.env["SHORE_DATA_DIR"] ?? "", file);
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

function thread(id: string, more: Partial<ThreadView> = {}): ThreadView {
  return { id, created_at: "2026-11-12T00:00:00Z", compaction: false, home: false, current: false, ...more };
}

const LISTING = { character: "ada", home: "main", current: "main", threads: [thread("main", { compaction: true, home: true, current: true })] };

function shown(text: string): string[] {
  return text.split("\n").map((line) => line.split(/\s+/).filter((word) => word !== "").join(" ").replace(/─+$/, "").trimEnd());
}

describe("each thread command line sends the daemon exactly this command", () => {
  const cases: [readonly string[], string, unknown][] = [
    [["thread"], "list_threads", {}],
    [["thread", "new", "eval", "--label", "Agent SDK eval", "--model", "claude-agent:opus5", "--compaction"], "create_thread", { name: "eval", label: "Agent SDK eval", model: "claude-agent:opus5", compaction: true }],
    [["thread", "new", "lighthouse", "--purpose", "The lighthouse story", "--file", "stories/lighthouse.md", "--file", "!git log --oneline -5"], "create_thread", { name: "lighthouse", label: null, model: null, compaction: false, purpose: "The lighthouse story", pins: ["stories/lighthouse.md", "!git log --oneline -5"] }],
    [["thread", "set", "lighthouse", "--label", "The lighthouse"], "thread_label", { name: "lighthouse", label: "The lighthouse" }],
    [["thread", "set", "lighthouse", "--no-label"], "thread_label", { name: "lighthouse", label: null }],
    [["thread", "set", "lighthouse", "--no-purpose"], "thread_purpose", { name: "lighthouse", purpose: null }],
    [["thread", "set", "lighthouse", "--purpose", "A story"], "thread_purpose", { name: "lighthouse", purpose: "A story" }],
    [["thread", "set", "lighthouse", "--file", "stories/lighthouse.md", "--file", "!date"], "thread_pins", { name: "lighthouse", pins: ["stories/lighthouse.md", "!date"] }],
    [["thread", "set", "garden", "--no-files"], "thread_pins", { name: "garden", pins: [] }],
    [["thread", "set", "lighthouse", "--lock"], "thread_lock", { name: "lighthouse", locked: true }],
    [["thread", "set", "lighthouse", "--no-lock"], "thread_lock", { name: "lighthouse", locked: false }],
    [["thread", "set", "lighthouse", "--hold"], "thread_hold", { name: "lighthouse", on_hold: true }],
    [["thread", "set", "lighthouse", "--no-hold"], "thread_hold", { name: "lighthouse", on_hold: false }],
    [["thread", "set", "lighthouse", "--no-archive"], "unarchive_thread", { name: "lighthouse" }],
    [["thread", "set", "lighthouse", "--home"], "thread_home", { name: "lighthouse" }],
    [["thread", "set", "lighthouse", "--compaction"], "thread_compaction", { name: "lighthouse", compaction: true }],
    [["thread", "set", "lighthouse", "--no-compaction"], "thread_compaction", { name: "lighthouse", compaction: false }],
    [["thread", "set", "lighthouse", "--model", "anthropic:opus"], "thread_model", { name: "lighthouse", model: "anthropic:opus" }],
    [["thread", "set", "lighthouse", "--no-model"], "thread_model", { name: "lighthouse", model: null }],
    [["thread", "move", "lighthouse", "--folder", "Stories", "--before", "tide"], "thread_move", { name: "lighthouse", folder: "Stories", before: "tide" }],
    [["thread", "move", "lighthouse", "--no-folder"], "thread_move", { name: "lighthouse", folder: "", before: null }],
    [["thread", "move", "lighthouse"], "thread_move", { name: "lighthouse", folder: null, before: null }],
    [["thread", "sort", "activity"], "thread_sort", { by_activity: true }],
    [["thread", "sort", "manual"], "thread_sort", { by_activity: false }],
    [["thread", "folder", "new", "Stories"], "thread_folder_create", { name: "Stories" }],
    [["thread", "folder", "rename", "Stories", "Tales"], "thread_folder_rename", { name: "Stories", to: "Tales" }],
    [["thread", "folder", "delete", "Stories"], "thread_folder_delete", { name: "Stories" }],
    [["thread", "folder", "move", "Stories", "--before", "Work"], "thread_folder_move", { name: "Stories", before: "Work" }],
    [["thread", "folder", "move", "Stories"], "thread_folder_move", { name: "Stories", before: null }],
    [["thread", "folder", "sort", "Stories", "manual"], "thread_folder_sort", { name: "Stories", by_activity: false }],
    [["thread", "folder", "sort", "Stories", "activity"], "thread_folder_sort", { name: "Stories", by_activity: true }],
    [["thread", "fork", "draft"], "fork_thread", { name: "draft", from: null, turns: null }],
    [["thread", "fork", "draft", "--from", "main", "--turns", "3"], "fork_thread", { name: "draft", from: "main", turns: 3 }],
  ];
  for (const [argv, name, body] of cases) {
    test(argv.join(" "), async () => {
      const fork = { fork: { fork_id: "f_1", thread: "draft", source: "main", created_at: "2026-11-12T00:00:00Z", turns: 3, scope: "full" } };
      const daemon = answering(() => (name === "fork_thread" ? { ...LISTING, ...fork } : LISTING));
      const ran = await daemon.run(argv);
      expect([ran.code, ran.stderr]).toEqual([0, ""]);
      expect(daemon.calls.map((call): unknown[] => [call.name, call.body])).toEqual([[name, body]]);
    });
  }

  test("a thread's prompt is asked for as it is, or refreshed first", async () => {
    const view = { thread: "story", parts: [], pins: [] };
    const daemon = answering(() => view);
    await daemon.run(["thread", "prompt", "story"]);
    await daemon.run(["thread", "prompt", "story", "--refresh"]);
    expect(daemon.calls.map((call) => [call.name, call.body])).toEqual([["thread_prompt", { name: "story" }], ["thread_prompt_refresh", { name: "story" }]]);
  });

  test("a fork's turns must be a count, and a folder and --no-folder can't go together", async () => {
    const daemon = answering(() => LISTING);
    const turns = await daemon.run(["thread", "fork", "x", "--turns", "-1"]);
    expect(turns.code).toBe(2);
    const both = await daemon.run(["thread", "move", "x", "--folder", "A", "--no-folder"]);
    expect(both.stderr).toStartWith("error: the argument '--folder <FOLDER>' cannot be used with '--no-folder'");
    expect(daemon.calls).toEqual([]);
  });
});

describe("changing a thread", () => {
  test("every change given is made, an archived thread is brought back first and archiving comes last", async () => {
    const daemon = answering(() => LISTING);
    const ran = await daemon.run(["thread", "set", "old", "--archive", "--home", "--no-hold", "--lock", "--no-compaction", "--model", "m", "--file", "a.md", "--purpose", "P", "--label", "L"]);
    expect([ran.code, ran.stderr]).toEqual([0, ""]);
    expect(daemon.calls.map((call) => [call.name, call.body])).toEqual([
      ["thread_label", { name: "old", label: "L" }],
      ["thread_purpose", { name: "old", purpose: "P" }],
      ["thread_pins", { name: "old", pins: ["a.md"] }],
      ["thread_model", { name: "old", model: "m" }],
      ["thread_compaction", { name: "old", compaction: false }],
      ["thread_lock", { name: "old", locked: true }],
      ["thread_hold", { name: "old", on_hold: false }],
      ["thread_home", { name: "old" }],
      ["archive_thread", { name: "old" }],
    ]);
    expect(ran.stdout).toBe((await daemon.run(["thread"])).stdout);
    const back = answering(() => LISTING);
    await back.run(["thread", "set", "old", "--label", "L", "--no-archive"]);
    expect(back.calls.map((call) => call.name)).toEqual(["unarchive_thread", "thread_label"]);
  });

  test("nothing to change, or a change and its opposite, is refused before anything is sent", async () => {
    const daemon = answering(() => LISTING);
    expect(await daemon.run(["thread", "set", "main"])).toEqual({ code: 1, stdout: "", stderr: "error: say what to change; `shore thread set --help` lists what can be\n" });
    for (const [on, off, value] of [["label", "no-label", " <LABEL>"], ["purpose", "no-purpose", " <PURPOSE>"], ["file", "no-files", " <FILE>"], ["model", "no-model", " <MODEL>"], ["lock", "no-lock", ""], ["hold", "no-hold", ""], ["compaction", "no-compaction", ""], ["archive", "no-archive", ""]] as const) {
      const both = await daemon.run(["thread", "set", "main", `--${on}`, ...(value === "" ? [] : ["x"]), `--${off}`]);
      expect([on, both.code, both.stderr.split("\n")[0]]).toEqual([on, 2, `error: the argument '--${on}${value}' cannot be used with '--${off}'`]);
    }
    expect(daemon.calls).toEqual([]);
  });
});

describe("thread listings", () => {
  test("a thread list shows unread counts, labels and purposes, and folders with nothing in them", () => {
    const lines = shown(threadList(PLAIN, {
      character: "ada", home: "main", current: "main",
      threads: [
        thread("main", { current: true, home: true, unread: 0, compaction: true, label: "daily", purpose: "" }),
        thread("side", { folder: "work", unread: 2, label: "", purpose: "planning" }),
        thread("trip", { folder: "work", label: "Lisbon", purpose: "the june trip" }),
      ],
      folders: [{ name: "work" }, { name: "someday" }],
    }));
    expect(lines.slice(0, 5)).toEqual([
      "── threads · ada",
      "* main home · compacts at limits daily",
      "side in work · 2 new · compacts when full planning",
      "trip in work · compacts when full Lisbon — the june trip",
      "",
    ]);
    expect(lines).toContain("empty folders: someday");
  });

  test("a thread list carries no legend; the thread commands' help explains each mark", () => {
    expect(threadList(PLAIN, LISTING).split("\n").slice(-2)).toEqual(["  * main  home · compacts at limits", ""]);
  });

  test("a thread list marks each kind of thread in its row", () => {
    const listing = {
      character: "", home: "main", current: "main",
      threads: [thread("main", { home: true, current: true, warm: true }), thread("old", { archived: "2026-11-01T00:00:00Z" }), thread("quiet", { locked: true, on_hold: true })],
    };
    expect(threadList(PLAIN, listing)).toBe([
      `── threads ${"─".repeat(69)}`,
      "  * main   home · cache warm · compacts when full",
      "    old    compacts when full · archived",
      "    quiet  compacts when full · locked · on hold",
      "",
    ].join("\n"));
    expect(threadList(PLAIN, { ...listing, threads: [] })).toBe(`── threads ${"─".repeat(69)}\n  (no threads)\n`);
    expect(threadList({ coloured: true, decorated: true, width: 30 }, { ...listing, threads: [thread("main", { current: true })] })).toContain(`${ESC}[38;5;14m*${ESC}[0m ${ESC}[38;5;14mmain${ESC}[0m`);
  });

  test("a thread's facts say how far it has got, what it runs on, where it came from and what it keeps", () => {
    expect(threadFacts(thread("a"))).toBe("compacts when full");
    expect(threadFacts(thread("a", { turns: 0 }))).toBe("empty · compacts when full");
    expect(threadFacts(thread("a", { turns: 0, last_active: "2026-11-12T00:00:00Z" }))).toBe("0 turns · compacts when full");
    expect(threadFacts(thread("a", { turns: 1, unread: 1 }))).toBe("1 new · 1 turn · compacts when full");
    expect(threadFacts(thread("a", { turns: 7 }))).toBe("7 turns · compacts when full");
    expect(threadFacts(thread("a", { chat_model: "anthropic:opus", forked_from: { fork_id: "f", source: "main", created_at: "x", turns: 2 }, pins: ["a.md"] }))).toBe("compacts when full · anthropic:opus · forked from main · 1 prompt file");
    expect(threadFacts(thread("a", { chat_model: "", forked_from: { fork_id: "f", source: "", created_at: "x", turns: 2 }, pins: ["a.md", "b.md"], folder: "" }))).toBe("compacts when full · 2 prompt files");
    expect(threadNote({ label: "L", purpose: "P" })).toBe("L — P");
    expect(threadNote({ purpose: "P" })).toBe("P");
    expect(threadNote({ label: "L" })).toBe("L");
    expect(threadNote({})).toBe("");
  });

  test("a fork is noted as a snapshot of what it copied", () => {
    const fork = (scope: string, turns: number): string => threadList(PLAIN, { ...LISTING, fork: { fork_id: "f_1", thread: "draft", source: "main", created_at: "x", turns, scope: scope as "full" } });
    expect(fork("full", 4)).toEndWith("\n\n  draft started as a copy of main: the whole active context, 4 turns. From here, each changes on its own\n");
    expect(fork("last_turns", 1)).toContain("draft started as a copy of main: the last 1 turn. From here");
  });

  test("the bare listing and every kind of change start at the heading, and print JSON when asked", async () => {
    const daemon = answering(() => LISTING);
    const listed = await daemon.run(["thread"]);
    expect(listed.stdout).toStartWith("── threads · ada");
    const changes = [["thread", "set", "main", "--home"], ["thread", "sort", "activity"], ["thread", "folder", "new", "Stories"]];
    for (const change of changes) expect((await daemon.run(change)).stdout).toBe(listed.stdout);
    expect(JSON.parse((await daemon.run(["thread", "--json"])).stdout)).toEqual(LISTING);
    for (const change of changes) expect(JSON.parse((await daemon.run([...change, "--json"])).stdout)).toEqual(LISTING);
  });
});

describe("choosing and archiving threads", () => {
  test("switching thread saves it once the daemon serves it, and refuses one it doesn't", async () => {
    const daemon = answering(() => ({}), { hello: (asked) => ({ character: "ada", thread: asked.thread === "garden" ? "garden" : "main" }) });
    expect(await daemon.run(["thread", "use", "garden"])).toEqual({ code: 0, stderr: "", stdout: "Talking in thread garden\n" });
    const shadowed = await daemon.run(["thread", "use", "garden"], {}, { SHORE_THREAD: "main" });
    expect([shadowed.stdout, shadowed.stderr]).toEqual(["Talking in thread garden\n", "warning: SHORE_THREAD names main in this shell, so commands here still talk in main; unset it to use garden\n"]);
    expect(saved(daemon, "active_thread/ada")).toBe("garden");
    expect(await daemon.run(["thread", "use", "nowhere"])).toEqual({ code: 1, stdout: "", stderr: "error: no thread named \"nowhere\" for ada; `shore thread` lists them\n" });
    expect(saved(daemon, "active_thread/ada")).toBe("garden");
    expect(daemon.calls).toEqual([]);
  });

  test("a saved thread that can't be forgotten after archiving it is reported", async () => {
    const daemon = answering(() => LISTING, { hello: (asked) => ({ character: "ada", thread: asked.thread ?? "main" }) });
    save(daemon, "active_thread/ada", "lighthouse");
    const folder = join(daemon.env["SHORE_DATA_DIR"] ?? "", "active_thread");
    chmodSync(folder, 0o555);
    try {
      const archived = await daemon.run(["thread", "set", "lighthouse", "--archive"]);
      expect(archived.code).toBe(0);
      expect(archived.stdout).not.toContain("was your saved thread");
      expect(archived.stderr).toStartWith("error: could not forget thread lighthouse: ");
    } finally {
      chmodSync(folder, 0o755);
    }
  });

  test("archiving the saved thread forgets it, and warns when the shell still names it", async () => {
    const daemon = answering(() => LISTING, { hello: (asked) => ({ character: "ada", thread: asked.thread ?? "main" }) });
    save(daemon, "active_thread/ada", "lighthouse");
    const archived = await daemon.run(["thread", "set", "lighthouse", "--archive"]);
    expect(archived.stdout).toStartWith("── threads · ada");
    expect([archived.stderr, saved(daemon, "active_thread/ada")]).toEqual(["lighthouse was the thread you talked in; back to the home thread\n", undefined]);
    const named = await daemon.run(["thread", "set", "lighthouse", "--archive"], {}, { SHORE_THREAD: "lighthouse" });
    expect(named.stderr).toBe("warning: SHORE_THREAD still names lighthouse in this shell; unset it\n");
    save(daemon, "active_thread/ada", "garden");
    const json = await daemon.run(["thread", "set", "garden", "--archive", "--json"]);
    expect(JSON.parse(json.stdout)).toEqual(LISTING);
    expect(json.stderr).toBe("garden was the thread you talked in; back to the home thread\n");
    expect(saved(daemon, "active_thread/ada")).toBeUndefined();
    save(daemon, "active_thread/ada", "garden");
    await daemon.run(["thread", "set", "other", "--archive"]);
    expect(saved(daemon, "active_thread/ada")).toBe("garden");
  });
});

describe("a thread's prompt", () => {
  const PROMPT: ThreadPromptView = {
    thread: "story",
    parts: [
      { label: "SOUL.md", text: "Frank keeps the lighthouse.\nHe writes at night.", changed: true },
      { label: "thread_pins", text: "Pinned here.\n\n## notes/plan.md\n\nChapter three.", changed: false },
    ],
    pins: [
      { pin: "notes/plan.md", bytes: 14, shown: "whole", changed: true },
      { pin: "stories/long.md", bytes: 33_280, shown: "cut", changed: false },
      { pin: "stories/longer.md", bytes: 1024, shown: "left_out", changed: false },
      { pin: "notes/gone.md", bytes: 0, shown: "nothing", changed: false },
      { pin: "!git log --oneline -5", bytes: 0, shown: "nothing", changed: false },
    ],
  };

  test("it shows each part of the system prompt and what each prompt file shows", async () => {
    const ran = await answering(() => PROMPT).run(["thread", "prompt", "story"]);
    expect(ran.stdout).toBe("── SOUL.md · changed in the workspace since; --refresh shows the new version ────────\n  Frank keeps the lighthouse.\n  He writes at night.\n\n── thread_pins ─────────────────────────────────────────────────────────────────\n  Pinned here.\n\n  ## notes/plan.md\n\n  Chapter three.\n\n── prompt files ────────────────────────────────────────────────────────────────\n  notes/plan.md          14 B  changed in the workspace since; --refresh shows the new version\n  stories/long.md        32.5 KB, cut: past what a thread's prompt files can take together\n  stories/longer.md      1 KB, left out: past what a thread's prompt files can take together\n  notes/gone.md          empty, or not in the workspace\n  !git log --oneline -5  hasn't run yet; it runs with the next message\n");
    expect(JSON.parse((await answering(() => PROMPT).run(["thread", "prompt", "story", "--json"])).stdout)).toEqual(PROMPT);
  });

  test("a thread without prompt files lists none, and one without a prompt says so", async () => {
    const bare = await answering(() => ({ thread: "bare", parts: [{ label: "SOUL.md", text: "Frank.", changed: false }], pins: [] })).run(["thread", "prompt", "bare", "--refresh"]);
    expect(bare.stdout).toBe("── SOUL.md ─────────────────────────────────────────────────────────────────────\n  Frank.\n");
    expect(threadPrompt(PLAIN, { thread: "bare", parts: [], pins: [] })).toBe("  (no system prompt)\n");
    expect(threadPrompt(PLAIN, { thread: "bare", parts: [], pins: [{ pin: "a.md", bytes: 1023, shown: "whole", changed: false }] })).toBe(`  (no system prompt)\n\n── prompt files ${"─".repeat(64)}\n  a.md  1023 B\n`);
  });

  test("a prompt file's state is coloured by whether the character sees it", () => {
    const coloured = threadPrompt({ coloured: true, decorated: true, width: 80 }, PROMPT);
    expect(coloured).toContain(`${ESC}[38;5;11m32.5 KB, cut`);
    expect(coloured).toContain(`${ESC}[38;5;9m1 KB, left out`);
    expect(coloured).toContain(`${ESC}[38;5;9mempty, or not in the workspace`);
    expect(coloured).toContain(`${ESC}[38;5;8mhasn't run yet`);
    expect(coloured).toContain(`  ${ESC}[38;5;8mnotes/plan.md${ESC}[0m          14 B  ${ESC}[38;5;8mchanged`);
    expect(threadPrompt(PLAIN, { thread: "t", parts: [], pins: [{ pin: "big", bytes: 2047, shown: "whole", changed: false }, { pin: "two", bytes: 2048, shown: "whole", changed: false }] })).toContain("  big  1.9 KB\n  two  2 KB\n");
  });
});
