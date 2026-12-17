import { describe, expect, test } from "bun:test";

import type { ConfigSchemaEntry, ProjectView, ThreadView } from "../src/protocol/operations.ts";
import { archivedAlone, archivedOf, everyThread, folderNames, groupName, hiddenOf, liveProjects, NO_PROJECT, oneList, pinnedOf, projectGroups, readOnlyThread, recency, shownUnread, threadsByCharacter, threadsInProject, threadsOnScreen, totalUnread, unreadEverywhere, unreadIn, waitingInSidebar, waitingOf, type Looking } from "../src/browser/sidebar/order.ts";
import { assertSettingsCoverage, configAt, settingControl, settingText } from "../src/browser/settings_forms.ts";

function thread(id: string, overrides: Partial<ThreadView> = {}): ThreadView {
  return { id, created_at: "2026-11-01T00:00:00Z", current: false, ...overrides };
}

function project(id: string, overrides: Partial<ProjectView> = {}): ProjectView {
  return { id, name: id, files: [], created_at: "2026-11-01T00:00:00Z", created_by: "user", history: [], ...overrides };
}

const ids = (threads: readonly ThreadView[]) => threads.map((item) => item.id);

const local = (day: number, hour = 12) => new Date(2026, 10, day, hour).toISOString();
const looking = (over: Partial<Looking> = {}): Looking => ({ open: null, shown: over.open ?? null, focused: true, ...over });

describe("the sidebar's thread order", () => {
  const woke = { reminder: 1, note: "Trim the lamp.", at: local(20, 6) };
  const threads = [
    thread("main", { last_active: local(20, 14) }),
    thread("week", { created_at: local(13, 0) }),
    thread("fresh", { last_active: local(20, 9) }),
    thread("told", { project: "tales", waiting: true, last_active: local(17) }),
    thread("unread", { unread: 2, last_active: local(19) }),
    thread("pin2", { pinned: "2026-11-05T00:00:00Z", last_active: local(20, 10) }),
    thread("pin1", { pinned: "2026-11-02T00:00:00Z" }),
    thread("pin3", { pinned: "2026-11-01T00:00:00Z", waiting: true, last_active: local(16) }),
    thread("lighthouse", { project: "stories", last_active: local(18) }),
    thread("keeper", { project: "stories", last_active: local(20, 8) }),
    thread("draft", { project: "gone-project", last_active: local(20, 7) }),
    thread("quiet", { quiet: true, wake: woke, last_active: local(20, 6) }),
    thread("lamp", { project: "stories", quiet: true, wake: woke, last_active: local(20, 5) }),
    thread("gone", { archived: "2026-11-02T00:00:00Z" }),
    thread("long-gone", { archived: "2026-11-01T00:00:00Z", pinned: "2026-10-01T00:00:00Z", project: "stories", unread: 1 }),
  ];
  const projects = [project("stories", { name: "Stories" }), project("tales"), project("empty"), project("gone-project", { name: "Gone", archived: "2026-11-03T00:00:00Z" })];
  const drawn = (look: Looking) => { const { pinned, waiting, recent } = oneList(threads, look); return [ids(pinned), ids(waiting), ids(recent)]; };
  const groups = (look: Looking, pinned: string[] = []) => projectGroups(threads, projects, pinned, look).map((group) => [groupName(group), ids(group.threads)]);

  test("in one list, the pinned threads lead in the order they were pinned, the ones that wait for the user too, then what else waits, then the rest by last message, with each live thread in it once wherever it is kept", () => {
    expect(drawn(looking())).toEqual([
      ["pin3", "pin1", "pin2"],
      ["unread", "told"],
      ["main", "fresh", "keeper", "draft", "lighthouse", "week"],
    ]);
    expect(drawn(looking({ open: "unread" })), "reading a thread moves it to its place by last message").toEqual([
      ["pin3", "pin1", "pin2"],
      ["told"],
      ["main", "fresh", "keeper", "draft", "unread", "lighthouse", "week"],
    ]);
  });

  test("by project, the ones with something waiting lead, then the pinned projects, then the rest by last message, each with its threads newest first and those in no project together", () => {
    expect(groups(looking()), "a project with nothing to open is left out, and one that isn't listed goes by its id").toEqual([
      ["No project", ["main", "pin2", "fresh", "unread", "pin3", "week", "pin1"]],
      ["tales", ["told"]],
      ["Stories", ["keeper", "lighthouse"]],
      ["Gone", ["draft"]],
    ]);
    expect(groups(looking(), ["gone-project", "empty", "stories"]).map(([name]) => name), "a pinned project is there with nothing in it, unless it is archived").toEqual(["No project", "tales", "Stories", "Gone", "empty"]);
    expect(projectGroups([thread("lost", { project: "nowhere" })], projects, [], looking()).map((group) => [group.id, groupName(group), group.project])).toEqual([["nowhere", "nowhere", undefined]]);
    expect(projectGroups([thread("loose")], [], [], looking()).map((group) => group.id)).toEqual([NO_PROJECT]);
  });

  test("a wake that wrote nothing is in neither layout until it is open or pinned", () => {
    expect(drawn(looking({ open: "quiet" }))[2]).toEqual(["main", "fresh", "keeper", "draft", "quiet", "lighthouse", "week"]);
    expect(drawn(looking({ open: "main", shown: "lamp" }))[2], "nor until it is the one being opened").toContain("lamp");
    expect(groups(looking({ open: "lamp" }))[2]).toEqual(["Stories", ["keeper", "lamp", "lighthouse"]]);
    const kept = [thread("kept", { quiet: true, pinned: local(1) })];
    expect([ids(oneList(kept, looking()).pinned), projectGroups(kept, [], [], looking()).map((group) => ids(group.threads))]).toEqual([["kept"], [["kept"]]]);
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

  test("a hidden thread is in neither layout, pinned or waiting though it is, but still waits, and is still looked through for the next unread one after those on screen", () => {
    const kept = [thread("main", { last_active: local(20) }), thread("old", { hidden: local(1), last_active: local(2) }), thread("new", { hidden: local(1), pinned: local(1), unread: 1, project: "stories", last_active: local(3) }), thread("gone", { hidden: local(1), archived: local(4) })];
    expect([ids(hiddenOf(kept)), ids(threadsOnScreen(kept, projects, [], looking(), false)), ids(threadsOnScreen(kept, projects, [], looking({ open: "old" }), true))]).toEqual([["new", "old"], ["main"], ["main"]]);
    expect([ids(waitingOf(kept, null, true)), ids(waitingInSidebar(kept, looking())), ids(everyThread(kept, kept.slice(0, 1)))]).toEqual([["new"], [], ["main", "new", "old", "gone"]]);
  });

  test("a project's page has the threads to open apart from its quiet wakes, and an archived project's has the threads archived in it", () => {
    const split = (of: Pick<ProjectView, "id" | "archived">) => { const { heard, quiet } = threadsInProject(threads, of); return [ids(heard), ids(quiet)]; };
    expect([split({ id: "stories" }), split({ id: "stories", archived: local(3) }), split({ id: "empty" })]).toEqual([[["keeper", "lighthouse"], ["lamp"]], [["keeper", "lighthouse", "long-gone"], ["lamp"]], [[], []]]);
  });

  test("archived threads are listed latest archived first, without those that went with their project", () => {
    expect(ids(archivedOf(threads))).toEqual(["gone", "long-gone"]);
    expect(ids(archivedAlone(threads, projects)), "its project is not archived").toEqual(["gone", "long-gone"]);
    expect(ids(archivedAlone(threads, [project("stories", { archived: local(3) })]))).toEqual(["gone"]);
  });

  test("projects to choose from are the live ones by name, and folders are named once however they are written", () => {
    expect(liveProjects([project("b", { name: "beans" }), project("z", { name: "Attic" }), project("old", { name: "aaa", archived: local(1) }), project("c", { name: "Cellar" })]).map((each) => each.name)).toEqual(["Attic", "beans", "Cellar"]);
    expect(folderNames([project("a", { folder: "rp" }), project("b", { folder: "Games" }), project("c", { folder: "RP" }), project("d")])).toEqual(["Games", "rp"]);
  });

  test("the pieces each give what the sidebar draws from", () => {
    expect(ids(pinnedOf(threads))).toEqual(["pin3", "pin1", "pin2"]);
    expect([recency(thread("x", { last_active: "b" })), recency(thread("x", { created_at: "a" }))]).toEqual(["b", "a"]);
  });

  test("Alt and the arrows go through the threads in the order the sidebar draws them, in either layout", () => {
    const order = (grouped: boolean, look = looking()) => ids(threadsOnScreen(threads, projects, ["stories"], look, grouped));
    expect(order(false)).toEqual(["pin3", "pin1", "pin2", "unread", "told", "main", "fresh", "keeper", "draft", "lighthouse", "week"]);
    expect(order(true)).toEqual(["main", "pin2", "fresh", "unread", "pin3", "week", "pin1", "told", "keeper", "lighthouse", "draft"]);
    expect(order(true, looking({ open: "lamp" })).slice(8, 11)).toEqual(["keeper", "lamp", "lighthouse"]);
  });

  test("the next unread thread is looked for in every thread: the ones on screen, then the rest newest first, the archived last", () => {
    expect(ids(everyThread(threads, threadsOnScreen(threads, projects, [], looking(), false)))).toEqual(["pin3", "pin1", "pin2", "unread", "told", "main", "fresh", "keeper", "draft", "lighthouse", "week", "quiet", "lamp", "gone", "long-gone"]);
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
