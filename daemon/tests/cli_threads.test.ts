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
  return { id, created_at: "2026-11-12T00:00:00Z", current: false, ...more };
}

const LISTING = { character: "ada", current: "main", threads: [thread("main", { current: true })] };

function shown(text: string): string[] {
  return text.split("\n").map((line) => line.split(/\s+/).filter((word) => word !== "").join(" ").replace(/─+$/, "").trimEnd());
}

describe("each thread command line sends the daemon exactly this command", () => {
  const cases: [readonly string[], string, unknown][] = [
    [["thread"], "list_threads", {}],
    [["thread", "new", "eval", "--label", "Agent SDK eval", "--model", "claude-agent:opus5"], "create_thread", { name: "eval", label: "Agent SDK eval", project: null, model: "claude-agent:opus5" }],
    [["thread", "new", "lighthouse", "--project", "stories"], "create_thread", { name: "lighthouse", label: null, project: "stories", model: null }],
    [["thread", "set", "lighthouse", "--label", "The lighthouse"], "thread_label", { name: "lighthouse", label: "The lighthouse" }],
    [["thread", "set", "lighthouse", "--no-label"], "thread_label", { name: "lighthouse", label: null }],
    [["thread", "set", "lighthouse", "--project", "stories"], "thread_project", { name: "lighthouse", project: "stories" }],
    [["thread", "set", "lighthouse", "--no-project"], "thread_project", { name: "lighthouse", project: null }],
    [["thread", "set", "lighthouse", "--pin"], "thread_pin", { name: "lighthouse", pinned: true }],
    [["thread", "set", "lighthouse", "--no-pin"], "thread_pin", { name: "lighthouse", pinned: false }],
    [["thread", "set", "lighthouse", "--hide"], "thread_hide", { name: "lighthouse", hidden: true }],
    [["thread", "set", "lighthouse", "--no-hide"], "thread_hide", { name: "lighthouse", hidden: false }],
    [["thread", "set", "lighthouse", "--no-archive"], "unarchive_thread", { name: "lighthouse" }],
    [["thread", "set", "lighthouse", "--model", "anthropic:opus"], "thread_model", { name: "lighthouse", model: "anthropic:opus" }],
    [["thread", "set", "lighthouse", "--no-model"], "thread_model", { name: "lighthouse", model: null }],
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
    const view = { thread: "story", parts: [], pins: [], handover: null };
    const daemon = answering(() => view);
    await daemon.run(["thread", "prompt", "story"]);
    await daemon.run(["thread", "prompt", "story", "--refresh"]);
    expect(daemon.calls.map((call) => [call.name, call.body])).toEqual([["thread_prompt", { name: "story" }], ["thread_prompt_refresh", { name: "story" }]]);
  });

  test("a fork's turns must be a count, and the thread commands that are gone are refused", async () => {
    const daemon = answering(() => LISTING);
    const turns = await daemon.run(["thread", "fork", "x", "--turns", "-1"]);
    expect(turns.code).toBe(2);
    for (const gone of [["thread", "set", "x", "--purpose", "P"], ["thread", "set", "x", "--file", "a.md"], ["thread", "set", "x", "--favorite"], ["thread", "set", "x", "--hold"], ["thread", "set", "x", "--lock"], ["thread", "set", "x", "--compaction"], ["thread", "new", "x", "--no-compaction"]]) {
      expect([gone, (await daemon.run(gone)).code]).toEqual([gone, 2]);
    }
    const tags = await daemon.run(["thread", "tag", "rename", "Stories", "Tales"]);
    expect([tags.code, tags.stderr.split("\n")[0]]).toEqual([1, "error: use `shore thread use` to select one"]);
    expect(daemon.calls).toEqual([]);
  });
});

describe("changing a thread", () => {
  test("every change given is made, an archived thread is brought back first and archiving comes last", async () => {
    const daemon = answering(() => LISTING);
    const ran = await daemon.run(["thread", "set", "old", "--archive", "--pin", "--model", "m", "--project", "garden", "--label", "L"]);
    expect([ran.code, ran.stderr]).toEqual([0, ""]);
    expect(daemon.calls.map((call) => [call.name, call.body])).toEqual([
      ["thread_label", { name: "old", label: "L" }],
      ["thread_project", { name: "old", project: "garden" }],
      ["thread_pin", { name: "old", pinned: true }],
      ["thread_model", { name: "old", model: "m" }],
      ["archive_thread", { name: "old" }],
    ]);
    expect(ran.stdout).toBe((await daemon.run(["thread"])).stdout);
    const back = answering(() => LISTING);
    await back.run(["thread", "set", "old", "--label", "L", "--no-archive"]);
    expect(back.calls.map((call) => call.name)).toEqual(["unarchive_thread", "thread_label"]);
    const asked = answering(() => LISTING);
    expect((await asked.run(["thread", "set", "old", "--auto-label", "--pin"])).code).toBe(0);
    expect(asked.calls.map((call) => [call.name, call.body])).toEqual([["thread_label", { name: "old", auto: true }], ["thread_pin", { name: "old", pinned: true }]]);
  });

  test("nothing to change, or a change and its opposite, is refused before anything is sent", async () => {
    const daemon = answering(() => LISTING);
    expect(await daemon.run(["thread", "set", "main"])).toEqual({ code: 1, stdout: "", stderr: "error: no changes specified; see `shore thread set --help`\n" });
    for (const [on, off, value] of [["label", "no-label", " <LABEL>"], ["project", "no-project", " <PROJECT>"], ["pin", "no-pin", ""], ["hide", "no-hide", ""], ["model", "no-model", " <MODEL>"], ["archive", "no-archive", ""]] as const) {
      const both = await daemon.run(["thread", "set", "main", `--${on}`, ...(value === "" ? [] : ["x"]), `--${off}`]);
      expect([on, both.code, both.stderr.split("\n")[0]]).toEqual([on, 2, `error: the argument '--${on}${value}' cannot be used with '--${off}'`]);
    }
    const labelled = await daemon.run(["thread", "set", "main", "--label", "x", "--auto-label"]);
    expect([labelled.code, labelled.stderr]).toEqual([1, "error: cannot combine --label and --auto-label\n"]);
    const tucked = await daemon.run(["thread", "set", "main", "--pin", "--hide"]);
    expect([tucked.code, tucked.stderr], "a pinned thread is shown").toEqual([1, "error: cannot combine --pin and --hide\n"]);
    expect(daemon.calls).toEqual([]);
  });
});

describe("thread listings", () => {
  test("a thread list shows each thread's facts and its label, or the first line of the note of the reminder that woke it", () => {
    const woke = { reminder: 3, note: "Trim the lamp.\nAnd the wick.", at: "2026-11-01T09:00:00Z", set: "2026-10-31T09:00:00Z" };
    const lines = shown(threadList(PLAIN, {
      character: "ada", current: "main",
      threads: [
        thread("main", { current: true, unread: 0, label: "daily" }),
        thread("side", { pinned: "2026-11-01T00:00:00Z", project: "garden", unread: 2, label: "" }),
        thread("lamp", { wake: woke, quiet: true }),
        thread("wick", { wake: woke, label: "The wick" }),
        thread("tucked", { hidden: "2026-11-01T00:00:00Z", project: "garden" }),
      ],
    }));
    expect(lines).toEqual([
      "── threads · ada",
      "* main daily",
      "side pinned · in garden · 2 new",
      "lamp reminder 3, quiet Trim the lamp.",
      "wick reminder 3 The wick",
      "tucked hidden · in garden",
      "",
    ]);
  });

  test("a thread list carries no legend; the thread commands' help explains each mark", () => {
    expect(threadList(PLAIN, LISTING).split("\n").slice(-2)).toEqual(["  * main", ""]);
  });

  test("a thread list marks each kind of thread in its row", () => {
    const listing = {
      character: "", current: "main",
      threads: [thread("main", { current: true, warm: true }), thread("old", { archived: "2026-11-01T00:00:00Z" }), thread("story", { project: "tales" })],
    };
    expect(threadList(PLAIN, listing)).toBe([
      `── threads ${"─".repeat(69)}`,
      "  * main   cache warm",
      "    old    archived",
      "    story  in tales",
      "",
    ].join("\n"));
    expect(threadList(PLAIN, { ...listing, threads: [] })).toBe(`── threads ${"─".repeat(69)}\n  (no threads)\n`);
    expect(threadList({ coloured: true, decorated: true, width: 30 }, { ...listing, threads: [thread("main", { current: true })] })).toContain(`${ESC}[38;5;14m*${ESC}[0m ${ESC}[38;5;14mmain${ESC}[0m`);
  });

  test("a thread's facts say how far it has got, what it runs on, where it came from and what it keeps", () => {
    expect(threadFacts(thread("a"))).toBe("");
    expect(threadFacts(thread("a", { turns: 0 }))).toBe("empty");
    expect(threadFacts(thread("a", { turns: 0, last_active: "2026-11-12T00:00:00Z" }))).toBe("0 turns");
    expect(threadFacts(thread("a", { turns: 1, unread: 1 }))).toBe("1 new · 1 turn");
    expect(threadFacts(thread("a", { turns: 7 }))).toBe("7 turns");
    expect(threadFacts(thread("a", { chat_model: "anthropic:opus", forked_from: { fork_id: "f", source: "main", created_at: "x", turns: 2 } }))).toBe("anthropic:opus · forked from main");
    expect(threadFacts(thread("a", { chat_model: "", project: "", forked_from: { fork_id: "f", source: "", created_at: "x", turns: 2 } }))).toBe("");
    const woke = (note: string) => ({ reminder: 1, note, at: "x" });
    expect(threadNote({ label: "L" })).toBe("L");
    expect(threadNote({})).toBe("");
    expect(threadNote({ label: "", wake: woke("Trim.\nMore.") })).toBe("Trim.");
    expect(threadNote({ wake: woke("\nMore.") })).toBe("");
    expect(threadNote({ label: "L", wake: woke("Trim.") })).toBe("L");
  });

  test("a fork is noted as a snapshot of what it copied", () => {
    const fork = (scope: string, turns: number): string => threadList(PLAIN, { ...LISTING, fork: { fork_id: "f_1", thread: "draft", source: "main", created_at: "x", turns, scope: scope as "full" } });
    expect(fork("full", 4)).toEndWith("\n\n  Forked draft from main: full active context (4 turns). Changes to either thread are independent\n");
    expect(fork("last_turns", 1)).toContain("Forked draft from main: last 1 turn. Changes to either thread are independent");
  });

  test("the bare listing and every kind of change start at the heading, and print JSON when asked", async () => {
    const daemon = answering(() => LISTING);
    const listed = await daemon.run(["thread"]);
    expect(listed.stdout).toStartWith("── threads · ada");
    const changes = [["thread", "set", "main", "--pin"], ["thread", "new", "garden"]];
    for (const change of changes) expect((await daemon.run(change)).stdout).toBe(listed.stdout);
    expect(JSON.parse((await daemon.run(["thread", "--json"])).stdout)).toEqual(LISTING);
    for (const change of changes) expect(JSON.parse((await daemon.run([...change, "--json"])).stdout)).toEqual(LISTING);
  });
});

describe("choosing and archiving threads", () => {
  test("switching thread saves it once the daemon serves it, and refuses one it doesn't", async () => {
    const daemon = answering(() => ({}), { hello: (asked) => ({ character: "ada", thread: asked.thread === "garden" ? "garden" : "main" }) });
    expect(await daemon.run(["thread", "use", "garden"])).toEqual({ code: 0, stderr: "", stdout: "Active thread set to garden\n" });
    const shadowed = await daemon.run(["thread", "use", "garden"], {}, { SHORE_THREAD: "main" });
    expect([shadowed.stdout, shadowed.stderr]).toEqual(["Active thread set to garden\n", "warning: SHORE_THREAD is set to main in this shell and overrides the saved selection; unset it to use garden\n"]);
    expect(saved(daemon, "active_thread/ada")).toBe("garden");
    expect(await daemon.run(["thread", "use", "nowhere"])).toEqual({ code: 1, stdout: "", stderr: "error: thread \"nowhere\" not found for ada; run `shore thread` to list available threads\n" });
    expect(saved(daemon, "active_thread/ada")).toBe("garden");
    const gone = answering(() => ({}), { character: null, thread: null });
    expect(await gone.run(["-c", "cal", "thread", "use", "garden"]), "the character is what is missing").toEqual({ code: 1, stdout: "", stderr: "error: character \"cal\" not found; run `shore character` to list available characters\n" });
    expect([...daemon.calls, ...gone.calls]).toEqual([]);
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
      expect(archived.stderr).toStartWith("error: failed to clear active thread lighthouse: ");
    } finally {
      chmodSync(folder, 0o755);
    }
  });

  test("archiving the saved thread forgets it, and warns when the shell still names it", async () => {
    const daemon = answering(() => LISTING, { hello: (asked) => ({ character: "ada", thread: asked.thread ?? "main" }) });
    save(daemon, "active_thread/ada", "lighthouse");
    const archived = await daemon.run(["thread", "set", "lighthouse", "--archive"]);
    expect(archived.stdout).toStartWith("── threads · ada");
    expect([archived.stderr, saved(daemon, "active_thread/ada")]).toEqual(["Cleared active thread lighthouse; falling back to most recently active thread\n", undefined]);
    const named = await daemon.run(["thread", "set", "lighthouse", "--archive"], {}, { SHORE_THREAD: "lighthouse" });
    expect(named.stderr).toBe("warning: SHORE_THREAD is still set to lighthouse in this shell; unset it\n");
    save(daemon, "active_thread/ada", "garden");
    const json = await daemon.run(["thread", "set", "garden", "--archive", "--json"]);
    expect(JSON.parse(json.stdout)).toEqual(LISTING);
    expect(json.stderr).toBe("Cleared active thread garden; falling back to most recently active thread\n");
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
      { label: "project", text: "The lighthouse story.\n\n## notes/plan.md\n\nChapter three.", changed: false },
    ],
    pins: [
      { pin: "notes/plan.md", bytes: 14, shown: "whole", changed: true },
      { pin: "stories/long.md", bytes: 33_280, shown: "cut", changed: false },
      { pin: "stories/longer.md", bytes: 1024, shown: "left_out", changed: false },
      { pin: "notes/gone.md", bytes: 0, shown: "nothing", changed: false },
      { pin: "!git log --oneline -5", bytes: 0, shown: "nothing", changed: false },
    ],
    handover: null,
  };

  test("it shows each part of the system prompt and what each prompt file shows", async () => {
    const ran = await answering(() => PROMPT).run(["thread", "prompt", "story"]);
    expect(ran.stdout).toBe(`── SOUL.md · modified in workspace; pass --refresh to reload ${"─".repeat(19)}\n  Frank keeps the lighthouse.\n  He writes at night.\n\n── project ${"─".repeat(69)}\n  The lighthouse story.\n\n  ## notes/plan.md\n\n  Chapter three.\n\n── project files ${"─".repeat(63)}\n  notes/plan.md          14 B  modified in workspace; pass --refresh to reload\n  stories/long.md        32.5 KB, truncated (exceeded project file size limit)\n  stories/longer.md      1 KB, omitted (exceeded project file size limit)\n  notes/gone.md          empty or missing in workspace\n  !git log --oneline -5  pending (runs on next message)\n`);
    expect(JSON.parse((await answering(() => PROMPT).run(["thread", "prompt", "story", "--json"])).stdout)).toEqual(PROMPT);
  });

  test("a thread without project files lists none, and one without a prompt says so", async () => {
    const bare = await answering(() => ({ thread: "bare", parts: [{ label: "SOUL.md", text: "Frank.", changed: false }], pins: [], handover: null })).run(["thread", "prompt", "bare", "--refresh"]);
    expect(bare.stdout).toBe("── SOUL.md ─────────────────────────────────────────────────────────────────────\n  Frank.\n");
    expect(threadPrompt(PLAIN, { thread: "bare", parts: [], pins: [], handover: null })).toBe("  (no system prompt)\n");
    expect(threadPrompt(PLAIN, { thread: "bare", parts: [], pins: [], handover: "The lamp is lit.\nThe door is shut." })).toBe(`  (no system prompt)\n\n── handover · opening handover ${"─".repeat(49)}\n  The lamp is lit.\n  The door is shut.\n`);
    expect(threadPrompt(PLAIN, { thread: "bare", parts: [], pins: [{ pin: "a.md", bytes: 1023, shown: "whole", changed: false }], handover: null })).toBe(`  (no system prompt)\n\n── project files ${"─".repeat(63)}\n  a.md  1023 B\n`);
  });

  test("a project file's state is coloured by whether the character sees it", () => {
    const coloured = threadPrompt({ coloured: true, decorated: true, width: 80 }, PROMPT);
    expect(coloured).toContain(`${ESC}[38;5;11m32.5 KB, truncated`);
    expect(coloured).toContain(`${ESC}[38;5;9m1 KB, omitted`);
    expect(coloured).toContain(`${ESC}[38;5;9mempty or missing in workspace`);
    expect(coloured).toContain(`${ESC}[38;5;8mpending (runs on next message)`);
    expect(coloured).toContain(`  ${ESC}[38;5;8mnotes/plan.md${ESC}[0m          14 B  ${ESC}[38;5;8mmodified`);
    expect(threadPrompt(PLAIN, { thread: "t", parts: [], pins: [{ pin: "big", bytes: 2047, shown: "whole", changed: false }, { pin: "two", bytes: 2048, shown: "whole", changed: false }], handover: null })).toContain("  big  1.9 KB\n  two  2 KB\n");
  });
});
