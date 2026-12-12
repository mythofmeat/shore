import { describe, expect, test } from "bun:test";

import type { ConfigSchemaEntry, ThreadView } from "../src/protocol/operations.ts";
import { filterKeys, filterOptions, filtering, hasTag, matches, NO_FILTER, ON_HOLD, readOnlyThread, shownFilter, sortThreads, tagsOf, threadSections, threadsOnScreen, toggled, unreadHidden } from "../src/browser/sidebar/order.ts";
import { assertSettingsCoverage, configAt, settingControl, settingText } from "../src/browser/settings_forms.ts";

function thread(id: string, overrides: Partial<ThreadView> = {}): ThreadView {
  return { id, created_at: "2026-11-01T00:00:00Z", compaction: true, home: false, current: false, ...overrides };
}

const ids = (threads: readonly ThreadView[]) => threads.map((item) => item.id);

const local = (day: number, hour = 12) => new Date(2026, 10, day, hour).toISOString();
const only = (...show: string[]) => ({ show, hide: [] });
const not = (...hide: string[]) => ({ show: [], hide });
const NOW = new Date(2026, 10, 20, 15).getTime();

describe("the sidebar's thread order", () => {
  const threads = [
    thread("main", { home: true, last_active: local(20, 14) }),
    thread("fresh", { last_active: local(20, 9), tags: ["work"] }),
    thread("midnight", { last_active: local(20, 0) }),
    thread("yesterday", { last_active: local(19), tags: ["Fiction", "work"] }),
    thread("week", { created_at: local(14, 0) }),
    thread("older", { created_at: local(13, 23), tags: ["fiction"] }),
    thread("ancient", { created_at: local(1) }),
    thread("star2", { favorite: "2026-11-05T00:00:00Z", last_active: local(20, 10) }),
    thread("star1", { favorite: "2026-11-02T00:00:00Z", tags: ["work"] }),
    thread("paused", { on_hold: true, last_active: local(20, 11), tags: ["work"] }),
    thread("wakes", { wakes: true, last_active: local(20, 13), tags: ["work"] }),
    thread("gone", { archived: "2026-11-02T00:00:00Z", tags: ["old tag"] }),
    thread("long-gone", { archived: "2026-11-01T00:00:00Z", favorite: "2026-10-01T00:00:00Z" }),
  ];
  const groups = (sections: ReturnType<typeof threadSections>) => sections.groups.map((group) => [group.name, ids(group.threads)]);

  test("home leads, then the favorites in the order they were made favorites, then the rest by last message under Today, This week and Earlier", () => {
    const sections = threadSections(threads, NO_FILTER, null, NOW);
    expect(ids(sections.home)).toEqual(["main"]);
    expect(ids(sections.favorites), "an archived favorite is archived").toEqual(["star1", "star2"]);
    expect(groups(sections), "a thread with no messages goes by when it was made, and nothing chosen shows the threads on hold too").toEqual([
      ["Today", ["paused", "fresh", "midnight"]],
      ["This week", ["yesterday", "week"]],
      ["Earlier", ["older", "ancient"]],
    ]);
    expect(ids(sections.wakes)).toEqual(["wakes"]);
    expect(ids(sections.archived), "latest archived first").toEqual(["gone", "long-gone"]);
    expect(threadSections(threads.filter((each) => ["main", "fresh"].includes(each.id)), NO_FILTER, null, NOW).groups.map((group) => group.name), "an empty group is left out").toEqual(["Today"]);
  });

  test("a tag shown shows every thread with it, on hold or not, whatever the tag's case, and home, the favorites, wakes and the archived threads stay", () => {
    const sections = threadSections(threads, only("WORK"), null, NOW);
    expect([ids(sections.home), ids(sections.favorites), groups(sections), ids(sections.wakes), ids(sections.archived)]).toEqual([
      ["main"], ["star1", "star2"], [["Today", ["paused", "fresh"]], ["This week", ["yesterday"]]], ["wakes"], ["gone", "long-gone"],
    ]);
    expect(groups(threadSections(threads, only("fiction"), null, NOW))).toEqual([["This week", ["yesterday"]], ["Earlier", ["older"]]]);
    expect(groups(threadSections(threads, only("fiction", ON_HOLD), null, NOW)), "several shown, a thread with any of them").toEqual([["Today", ["paused"]], ["This week", ["yesterday"]], ["Earlier", ["older"]]]);
  });

  test("a tag hidden hides every thread with it, favorites too, and wins over one shown; the open thread stays in sight whatever is chosen", () => {
    const sections = threadSections(threads, not("work"), null, NOW);
    expect([ids(sections.favorites), groups(sections)]).toEqual([["star2"], [["Today", ["midnight"]], ["This week", ["week"]], ["Earlier", ["older", "ancient"]]]]);
    expect(groups(threadSections(threads, not(ON_HOLD), null, NOW))[0], "On hold hidden").toEqual(["Today", ["fresh", "midnight"]]);
    expect(groups(threadSections(threads, { show: ["fiction"], hide: ["work"] }, null, NOW)), "a thread with both is hidden").toEqual([["Earlier", ["older"]]]);
    expect(groups(threadSections(threads, only(ON_HOLD), null, NOW))).toEqual([["Today", ["paused"]]]);
    expect(groups(threadSections(threads, only("fiction"), "midnight", NOW)), "the open thread keeps its place").toEqual([["Today", ["midnight"]], ["This week", ["yesterday"]], ["Earlier", ["older"]]]);
    expect(groups(threadSections(threads, not(ON_HOLD), "paused", NOW))[0]).toEqual(["Today", ["paused", "fresh", "midnight"]]);
    expect(ids(threadSections(threads, not("work"), "star1", NOW).favorites), "an open favorite stays too").toEqual(["star1", "star2"]);
  });

  test("the filter offers each tag once, by its first spelling, from threads not archived, most used first, then On hold while a thread is on hold", () => {
    expect(tagsOf(threads)).toEqual(["work", "Fiction"]);
    expect(tagsOf([thread("a", { tags: ["b", "Beta"] }), thread("b", { tags: ["alpha", "a"] }), thread("c", { tags: ["beta"] })]), "a tie goes by name").toEqual(["Beta", "a", "alpha", "b"]);
    expect(tagsOf([thread("a", { tags: ["b", "B"] }), thread("b", { tags: ["c"] }), thread("c", { tags: ["c"] })]), "a tag counts the threads that have it, once each").toEqual(["c", "b"]);
    expect([hasTag(thread("x", { tags: ["Work"] }), "work"), hasTag(thread("x"), "work")]).toEqual([true, false]);
    expect(filterKeys(threads)).toEqual(["work", "Fiction", ON_HOLD]);
    expect(filterKeys(threads.filter((each) => each.on_hold !== true)), "nothing on hold").toEqual(["work", "Fiction"]);
    expect(filterKeys([thread("x", { on_hold: true, archived: "2026-11-02T00:00:00Z" }), thread("y", { on_hold: true, wakes: true }), thread("z", { on_hold: true, home: true })]), "an archived thread, the wakes thread and home aren't on hold in the list").toEqual([]);
    const unread = new Map([["fresh", 2], ["wakes", 1], ["gone", 3]]);
    expect(filterOptions(threads, (each) => unread.get(each.id) ?? 0), "counted and lit only by threads the list would show").toEqual([
      { key: "work", count: 4, unread: true }, { key: "Fiction", count: 2, unread: false }, { key: ON_HOLD, count: 1, unread: false },
    ]);
    expect(filterOptions(threads, (each) => (each.id === "paused" ? 1 : 0))[2]).toEqual({ key: ON_HOLD, count: 1, unread: true });
  });

  test("a thread matches what is shown and not what is hidden, a choice is kept only for what is still there, and a tag goes on one side at a time", () => {
    const fresh = thread("fresh", { tags: ["work"] });
    const paused = thread("paused", { tags: ["work"], on_hold: true });
    expect([NO_FILTER, only(ON_HOLD), only("WORK"), only("fiction"), not(ON_HOLD), not("work"), only("fiction", "work")].map((filter) => [matches(fresh, filter), matches(paused, filter)])).toEqual([
      [true, true], [false, true], [true, true], [false, false], [true, false], [false, false], [true, true],
    ]);
    expect([filtering(NO_FILTER), filtering(only("a")), filtering(not("a"))]).toEqual([false, true, true]);
    expect(shownFilter(threads, { show: ["FICTION", "old tag", ON_HOLD], hide: ["WORK", "fiction"] }), "by the list's spelling, in the list's order, shown before hidden").toEqual({ show: ["Fiction", ON_HOLD], hide: ["work"] });
    expect([shownFilter(threads, only("WORK")), shownFilter(threads, not(ON_HOLD))]).toEqual([only("work"), not(ON_HOLD)]);
    expect(shownFilter(threads, { show: ["old tag"], hide: [] }), "nothing left").toBe(NO_FILTER);
    expect(shownFilter(threads.filter((each) => each.on_hold !== true), only(ON_HOLD))).toBe(NO_FILTER);
    expect([toggled(NO_FILTER, "work", "show"), toggled(only("work"), "WORK", "show"), toggled(only("work"), "work", "hide"), toggled(not("work"), "Work", "show"), toggled(not("work"), "work", "hide"), toggled(only("a"), "b", "show"), toggled(not("a"), "b", "hide")]).toEqual([
      only("work"), NO_FILTER, not("work"), only("Work"), NO_FILTER, only("a", "b"), not("a", "b"),
    ]);
    expect(toggled({ show: ["a", "b"], hide: ["c"] }, "a", "hide"), "the other choices stay").toEqual({ show: ["b"], hide: ["c", "a"] });
  });

  test("the filter knows when a thread it keeps out of the list has unread messages", () => {
    const lit = (id: string) => (each: ThreadView) => (each.id === id ? 1 : 0);
    expect([unreadHidden(threads, only("work"), null, lit("midnight")), unreadHidden(threads, only("work"), "midnight", lit("midnight")), unreadHidden(threads, only("work"), null, lit("fresh"))]).toEqual([true, false, false]);
    expect([unreadHidden(threads, only("fiction"), null, lit("star2")), unreadHidden(threads, not("work"), null, lit("star1"))], "a favorite is hidden only when struck out").toEqual([false, true]);
    expect([unreadHidden(threads, only("fiction"), null, lit("main")), unreadHidden(threads, only("fiction"), null, lit("wakes")), unreadHidden(threads, only("fiction"), null, lit("gone"))], "home, wakes and the archived threads aren't the filter's").toEqual([false, false, false]);
  });

  test("Alt and the arrows go through the threads in the order the sidebar draws them, reaching the archived ones only while their group is open", () => {
    expect(ids(threadsOnScreen(threads, NO_FILTER, false, null, NOW))).toEqual(["main", "star1", "star2", "paused", "fresh", "midnight", "yesterday", "week", "older", "ancient", "wakes"]);
    expect(ids(threadsOnScreen(threads, only("work"), false, "long-gone", NOW))).toEqual(["main", "star1", "star2", "paused", "fresh", "yesterday", "wakes", "long-gone"]);
    expect(ids(threadsOnScreen(threads, only(ON_HOLD), true, null, NOW)).slice(3)).toEqual(["paused", "wakes", "gone", "long-gone"]);
  });

  test("the next unread thread is looked for in every thread, filter or not: home, favorites, then the rest newest first, wakes and the archived last", () => {
    expect(ids(sortThreads(threads))).toEqual(["main", "star1", "star2", "paused", "fresh", "midnight", "yesterday", "week", "older", "ancient", "wakes", "gone", "long-gone"]);
    expect(ids(threadSections([thread("main", { home: true, wakes: true })], NO_FILTER, null, NOW).wakes), "home stays home").toEqual([]);
    expect(ids(threadSections([thread("wakes", { wakes: true, archived: "2026-11-02T00:00:00Z" })], NO_FILTER, null, NOW).wakes), "an archived one is archived").toEqual([]);
    expect([readOnlyThread(undefined), readOnlyThread(thread("x")), readOnlyThread(thread("x", { wakes: true })), readOnlyThread(thread("x", { archived: "2026-11-02T00:00:00Z" }))]).toEqual([false, false, true, true]);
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

test("scheduled conversations are listed apart, schedules by name and one-offs last, never among chat threads, read only, and archived ones only with the archived", () => {
  const threads = [
    thread("main", { home: true }),
    thread("chat", { last_active: local(20, 9) }),
    thread("one-offs", { feed: true, last_active: local(20, 14) }),
    thread("tide", { feed: true, schedule: "tide", label: "Tide" }),
    thread("lamp", { feed: true, schedule: "lamp" }),
    thread("beacon", { feed: true, schedule: "beacon", label: "beacon" }),
    thread("old", { feed: true, schedule: "old", archived: "2026-11-03T00:00:00Z" }),
    thread("wakes", { wakes: true }),
    thread("gone", { archived: "2026-11-04T00:00:00Z" }),
  ];
  const sections = threadSections(threads, NO_FILTER, null, NOW);
  expect([ids(sections.scheduled), sections.groups.flatMap((group) => ids(group.threads)), ids(sections.favorites), ids(sections.archived)]).toEqual([["beacon", "lamp", "tide", "one-offs"], ["chat"], [], ["gone", "old"]]);
  expect(ids(threadsOnScreen(threads, NO_FILTER, false, null, NOW))).toEqual(["main", "chat", "beacon", "lamp", "tide", "one-offs", "wakes"]);
  expect(ids(sortThreads(threads))).toEqual(["main", "chat", "beacon", "lamp", "tide", "one-offs", "wakes", "gone", "old"]);
  expect([readOnlyThread(thread("lamp", { feed: true })), readOnlyThread(thread("chat")), readOnlyThread(undefined)]).toEqual([true, false, false]);
});
