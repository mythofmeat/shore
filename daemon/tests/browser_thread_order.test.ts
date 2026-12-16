import { describe, expect, test } from "bun:test";

import type { ConfigSchemaEntry, ProjectView, ThreadView } from "../src/protocol/operations.ts";
import { archivedOf, byDate, looseOf, pinnedOf, projectRows, projectThreads, readOnlyThread, recency, shownUnread, sortThreads, threadsByCharacter, threadSections, threadsOnScreen, totalUnread, unreadEverywhere, unreadIn, waitingOf } from "../src/browser/sidebar/order.ts";
import { assertSettingsCoverage, configAt, settingControl, settingText } from "../src/browser/settings_forms.ts";

function thread(id: string, overrides: Partial<ThreadView> = {}): ThreadView {
  return { id, created_at: "2026-11-01T00:00:00Z", current: false, ...overrides };
}

function project(id: string, overrides: Partial<ProjectView> = {}): ProjectView {
  return { id, name: id, files: [], created_at: "2026-11-01T00:00:00Z", created_by: "user", history: [], ...overrides };
}

const ids = (threads: readonly ThreadView[]) => threads.map((item) => item.id);

const local = (day: number, hour = 12) => new Date(2026, 10, day, hour).toISOString();
const NOW = new Date(2026, 10, 20, 15).getTime();

describe("the sidebar's thread order", () => {
  const woke = { reminder: 1, note: "Trim the lamp.", at: local(20, 6) };
  const threads = [
    thread("main", { last_active: local(20, 14) }),
    thread("fresh", { last_active: local(20, 9) }),
    thread("midnight", { last_active: local(20, 0) }),
    thread("yesterday", { last_active: local(19) }),
    thread("week", { created_at: local(13, 0) }),
    thread("month", { created_at: local(12, 23) }),
    thread("ancient", { created_at: new Date(2026, 9, 20, 23).toISOString() }),
    thread("pin2", { pinned: "2026-11-05T00:00:00Z", last_active: local(20, 10) }),
    thread("pin1", { pinned: "2026-11-02T00:00:00Z" }),
    thread("lighthouse", { project: "stories", last_active: local(18) }),
    thread("keeper", { project: "stories", last_active: local(20, 8) }),
    thread("draft", { project: "gone-project", last_active: local(20, 7) }),
    thread("quiet", { quiet: true, wake: woke, last_active: local(20, 6) }),
    thread("loud", { wake: woke, last_active: local(20, 5) }),
    thread("gone", { archived: "2026-11-02T00:00:00Z" }),
    thread("long-gone", { archived: "2026-11-01T00:00:00Z", pinned: "2026-10-01T00:00:00Z", project: "stories" }),
  ];
  const projects = [project("stories"), project("tales"), project("gone-project", { archived: "2026-11-03T00:00:00Z" })];
  const groups = (sections: ReturnType<typeof threadSections>) => sections.groups.map((group) => [group.name, ids(group.threads)]);

  test("pinned threads lead in the order they were pinned, then each project with its threads newest first, then the rest by last message under Today, Previous 7 days, Previous 30 days and Older", () => {
    const sections = threadSections(threads, projects, null, NOW);
    expect(ids(sections.pinned), "an archived pin is archived").toEqual(["pin1", "pin2"]);
    expect(sections.projects.map((row) => [row.project.id, ids(row.threads)]), "an archived project is left out, and so is an archived thread in a live one").toEqual([["stories", ["keeper", "lighthouse"]], ["tales", []]]);
    expect(groups(sections), "a thread with no messages goes by when it was made; a project's threads, pinned ones and a quiet wake stay out").toEqual([
      ["Today", ["main", "fresh", "loud", "midnight"]],
      ["Previous 7 days", ["yesterday", "week"]],
      ["Previous 30 days", ["month"]],
      ["Older", ["ancient"]],
    ]);
    expect(sections.archived, "archived threads and archived projects are counted together").toBe(3);
    expect(threadSections(threads.filter((each) => ["main", "fresh"].includes(each.id)), [], null, NOW).groups.map((group) => group.name), "an empty group is left out").toEqual(["Today"]);
  });

  test("with projects not grouped, their threads take their place by last message among the rest, without those of an archived project, and Alt and the arrows follow", () => {
    const flat = threadSections(threads, projects, null, NOW, false);
    expect([flat.folders, flat.projects, ids(flat.pinned), flat.archived], "pinned and archived threads are as they were").toEqual([[], [], ["pin1", "pin2"], 3]);
    expect(groups(flat)).toEqual([
      ["Today", ["main", "fresh", "keeper", "loud", "midnight"]],
      ["Previous 7 days", ["yesterday", "lighthouse", "week"]],
      ["Previous 30 days", ["month"]],
      ["Older", ["ancient"]],
    ]);
    expect(groups(threadSections(threads, projects, "quiet", NOW, false))[0], "a quiet wake joins them while it is open").toEqual(["Today", ["main", "fresh", "keeper", "quiet", "loud", "midnight"]]);
    expect(ids(threadsOnScreen(threads, null, NOW, projects, false))).toEqual(["pin1", "pin2", "main", "fresh", "keeper", "loud", "midnight", "yesterday", "lighthouse", "week", "month", "ancient"]);
    expect(ids(threadsOnScreen(threads, null, NOW, projects)).slice(0, 4), "grouped unless it says otherwise").toEqual(["keeper", "lighthouse", "pin1", "pin2"]);
  });

  test("a quiet wake joins the list while it is open, and a thread in an archived project stays out of the list", () => {
    expect(groups(threadSections(threads, projects, "quiet", NOW))[0]).toEqual(["Today", ["main", "fresh", "quiet", "loud", "midnight"]]);
    expect(groups(threadSections(threads, projects, "draft", NOW))[0]).toEqual(["Today", ["main", "fresh", "loud", "midnight"]]);
  });

  test("a project's quiet wake stays out of the sidebar too, until it is open, and is still among the project's threads", () => {
    const inside = [thread("lamp", { project: "stories", quiet: true, wake: woke, last_active: local(20, 6) }), thread("keeper", { project: "stories", last_active: local(20, 8) })];
    const listed = (open: string | null) => threadSections(inside, projects, open, NOW).projects.map((row) => ids(row.threads));
    expect([listed(null), listed("lamp")]).toEqual([[["keeper"], []], [["keeper", "lamp"], []]]);
    expect([ids(threadsOnScreen(inside, null, NOW, projects)), ids(threadsOnScreen(inside, "lamp", NOW, projects))]).toEqual([["keeper"], ["keeper", "lamp"]]);
    expect(ids(projectThreads(inside, "stories"))).toEqual(["keeper", "lamp"]);
  });

  test("the threads waiting for the user are the unread ones and those the character wrote in unasked, newest first wherever they are kept, without archived or quiet ones", () => {
    const waiting = [
      thread("answered", { last_active: local(20, 14), unread: 0 }),
      thread("told", { project: "stories", waiting: true, last_active: local(18) }),
      thread("pinned", { pinned: local(1), unread: 2, last_active: local(19) }),
      thread("open", { unread: 1, last_active: local(20) }),
      thread("gone", { waiting: true, archived: local(20) }),
      thread("working", { waiting: true, unread: 1, quiet: true }),
    ];
    expect(ids(waitingOf(waiting, "open", true)), "what is being read isn't waiting").toEqual(["pinned", "told"]);
    expect(ids(waitingOf(waiting, "open", false))).toEqual(["open", "pinned", "told"]);
    expect(ids(waitingOf(waiting, "told", true)), "opening a thread the character started doesn't answer it").toEqual(["open", "pinned", "told"]);
  });

  test("a day's edges are local midnights, seven and thirty days back", () => {
    const edge = (at: Date) => byDate([thread("x", { last_active: at.toISOString() })], NOW)[0]?.name;
    expect([edge(new Date(2026, 10, 20, 0)), edge(new Date(2026, 10, 19, 23, 59)), edge(new Date(2026, 10, 13, 0)), edge(new Date(2026, 10, 12, 23, 59)), edge(new Date(2026, 9, 21, 0)), edge(new Date(2026, 9, 20, 23, 59))]).toEqual([
      "Today", "Previous 7 days", "Previous 7 days", "Previous 30 days", "Previous 30 days", "Older",
    ]);
  });

  test("the pieces each give what the sidebar draws from", () => {
    expect(ids(pinnedOf(threads))).toEqual(["pin1", "pin2"]);
    expect(ids(projectThreads(threads, "stories"))).toEqual(["keeper", "lighthouse"]);
    expect(projectRows(projects, threads, null).map((row) => row.project.id)).toEqual(["stories", "tales"]);
    expect(ids(looseOf(threads, null))).toEqual(["main", "fresh", "loud", "midnight", "yesterday", "week", "month", "ancient"]);
    expect(ids(archivedOf(threads)), "latest archived first").toEqual(["gone", "long-gone"]);
    expect([recency(thread("x", { last_active: "b" })), recency(thread("x", { created_at: "a" }))]).toEqual(["b", "a"]);
  });

  test("Alt and the arrows go through the pinned threads, then the list, in the order the sidebar draws them", () => {
    expect(ids(threadsOnScreen(threads, null, NOW))).toEqual(["pin1", "pin2", "main", "fresh", "loud", "midnight", "yesterday", "week", "month", "ancient"]);
    expect(ids(threadsOnScreen(threads, "quiet", NOW)).slice(2, 6)).toEqual(["main", "fresh", "quiet", "loud"]);
  });

  test("the next unread thread is looked for in every thread: the ones on screen, then the rest newest first, the archived last", () => {
    expect(ids(sortThreads(threads))).toEqual(["pin1", "pin2", "main", "fresh", "loud", "midnight", "yesterday", "week", "month", "ancient", "keeper", "draft", "quiet", "lighthouse", "gone", "long-gone"]);
    expect([readOnlyThread(undefined), readOnlyThread(thread("x")), readOnlyThread(thread("x", { wake: woke })), readOnlyThread(thread("x", { archived: "2026-11-02T00:00:00Z" }))]).toEqual([false, false, false, true]);
  });

  test("unread counts leave out the open thread while the window has focus, and add up every character's", () => {
    const counted = [thread("a", { unread: 2 }), thread("b", { unread: 3 }), thread("c")];
    expect([shownUnread(counted[0] ?? thread("x"), "a", true), shownUnread(counted[0] ?? thread("x"), "a", false), shownUnread(counted[0] ?? thread("x"), "b", true), shownUnread(thread("c"), null, false)]).toEqual([0, 2, 2, 0]);
    expect([unreadIn(counted, "a", true), unreadIn(counted, "a", false), totalUnread(counted)]).toEqual([3, 5, 5]);
    const state = { characters: [{ name: "ada" }, { name: "bo" }, { name: "cy" }], character: "ada", thread: "a", threads: counted, allThreads: [{ character: "bo", threads: [thread("x", { unread: 4 })] }, { character: "ada", threads: [thread("stale", { unread: 9 })] }] };
    expect(threadsByCharacter(state).map((each) => [each.character, ids(each.threads)])).toEqual([["ada", ["a", "b", "c"]], ["bo", ["x"]], ["cy", []]]);
    expect([unreadEverywhere(state, true), unreadEverywhere(state, false)]).toEqual([7, 9]);
  });
});

function entry(key: string, kind: ConfigSchemaEntry["kind"], overrides: Partial<ConfigSchemaEntry> = {}): ConfigSchemaEntry {
  return { key, kind, type: kind, settable: true, optional: false, restart_required: false, secret: false, values: [], ...overrides };
}

describe("editing a setting", () => {
  test("each kind of setting gets a control of its kind, with the range its width allows", () => {
    expect(settingControl(entry("a", "boolean"))).toEqual({ kind: "boolean" });
    expect(settingControl(entry("a", "string"))).toEqual({ kind: "string" });
    expect(settingControl(entry("a", "duration"))).toEqual({ kind: "string" });
    expect(settingControl(entry("a", "integer", { width: "u32" }))).toEqual({ kind: "integer", minimum: 0, maximum: 4_294_967_295 });
    expect(settingControl(entry("a", "integer"))).toEqual({ kind: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
    expect(settingControl(entry("a", "float"))).toEqual({ kind: "number" });
    expect(settingControl(entry("a", "enum", { values: ["low", "high"] }))).toEqual({ kind: "string", choices: ["low", "high"] });
    expect(() => settingControl(entry("mode", "enum"))).toThrow("Missing setting choices: mode");
    expect(settingControl(entry("a", "list", { item_kind: "integer", width: "u32" }))).toEqual({ kind: "array", item: { kind: "integer", minimum: 0, maximum: 4_294_967_295 } });
    for (const item of [undefined, "list", "table", "map", "unknown"] as const) {
      expect(() => settingControl(entry("tags", "list", item === undefined ? {} : { item_kind: item })), String(item)).toThrow("Unsupported setting collection: tags");
    }
    expect(() => settingControl(entry("servers", "table"))).toThrow("Unsupported editable setting: servers (table)");
  });

  test("a value is written as the text the config file takes, after checking it fits", () => {
    expect(settingText(entry("a", "list"), ["x", 1])).toBe('["x",1]');
    expect(() => settingText(entry("a", "list"), "x")).toThrow("Choose a collection of values");
    expect(settingText(entry("a", "integer"), 5)).toBe("5");
    expect(settingText(entry("a", "float"), 0.5)).toBe("0.5");
    expect(() => settingText(entry("a", "float"), Number.NaN)).toThrow("Enter a finite number");
    expect(() => settingText(entry("a", "integer"), "5")).toThrow("Enter a finite number");
    expect(settingText(entry("a", "boolean"), true)).toBe("true");
    expect(settingText(entry("a", "string"), "x")).toBe("x");
    expect(() => settingText(entry("a", "string"), null)).toThrow("Enter a value before saving");
    expect(() => settingText(entry("a", "string"), { x: 1 })).toThrow("Enter a value before saving");
  });

  test("a setting's current value is found by its dotted key, quoted parts included", () => {
    const config = { chat: { model: "opus" }, providers: { "my.provider": { keys: ["a"] } }, list: [1] };
    expect(configAt(config, "chat.model")).toBe("opus");
    expect(configAt(config, 'providers."my.provider".keys')).toEqual(["a"]);
    expect(configAt(config, "chat.missing")).toBeNull();
    expect(configAt(config, "list.0")).toBeNull();
    expect(configAt(config, "chat..model")).toBeNull();
    expect(configAt(config, "chat model")).toBeNull();
    expect(configAt("not an object", "chat")).toBeNull();
    expect(configAt({ toString: 1 }, "toString")).toBe(1);
    expect(configAt({}, "toString")).toBeNull();
    expect(configAt({ chat: "text" }, "chat.length"), "a plain value has no settings inside it").toBeNull();
  });

  test("every setting is either editable with a known control or deliberately read-only", () => {
    const renderers = new Set(["boolean", "string", "integer", "number", "array"]);
    expect(() => { assertSettingsCoverage([entry("a", "boolean"), entry("b", "list", { item_kind: "string" }), entry("c", "table", { settable: false }), entry("d.<index>.e", "string", { settable: false })], renderers); }).not.toThrow();
    expect(() => { assertSettingsCoverage([entry("a", "list", { item_kind: "string" })], new Set(["array"])); }).toThrow("Missing settings renderer: string");
    expect(() => { assertSettingsCoverage([entry("a", "boolean")], new Set(["string"])); }).toThrow("Missing settings renderer: boolean");
    expect(() => { assertSettingsCoverage([entry("version", "string", { settable: false })], renderers); }).toThrow("Unaccounted read-only setting: version");
    expect(() => { assertSettingsCoverage([entry("d.<index>.e", "boolean", { settable: false }), entry("m", "map", { settable: false }), entry("l", "list", { settable: false })], new Set()); }).not.toThrow();
  });
});
