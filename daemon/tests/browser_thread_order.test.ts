import { describe, expect, test } from "bun:test";

import type { ConfigSchemaEntry, ThreadView } from "../src/protocol/operations.ts";
import { hasTag, matches, ON_HOLD, readOnlyThread, shownFilter, sortThreads, tagsOf, threadSections, threadsOnScreen } from "../src/browser/sidebar/order.ts";
import { assertSettingsCoverage, configAt, settingControl, settingText } from "../src/browser/settings_forms.ts";

function thread(id: string, overrides: Partial<ThreadView> = {}): ThreadView {
  return { id, created_at: "2026-11-01T00:00:00Z", compaction: true, home: false, current: false, ...overrides };
}

const ids = (threads: readonly ThreadView[]) => threads.map((item) => item.id);

const local = (day: number, hour = 12) => new Date(2026, 10, day, hour).toISOString();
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
    const sections = threadSections(threads, null, null, NOW);
    expect(ids(sections.home)).toEqual(["main"]);
    expect(ids(sections.favorites), "an archived favorite is archived").toEqual(["star1", "star2"]);
    expect(groups(sections), "a thread with no messages goes by when it was made; on hold is left out of All").toEqual([
      ["Today", ["fresh", "midnight"]],
      ["This week", ["yesterday", "week"]],
      ["Earlier", ["older", "ancient"]],
    ]);
    expect(ids(sections.wakes)).toEqual(["wakes"]);
    expect(ids(sections.archived), "latest archived first").toEqual(["gone", "long-gone"]);
    expect(threadSections(threads.filter((each) => ["main", "fresh"].includes(each.id)), null, null, NOW).groups.map((group) => group.name), "an empty group is left out").toEqual(["Today"]);
  });

  test("a tag shows every thread with it, on hold or not, whatever the tag's case, and home, the favorites, wakes and the archived threads stay", () => {
    const sections = threadSections(threads, "WORK", null, NOW);
    expect([ids(sections.home), ids(sections.favorites), groups(sections), ids(sections.wakes), ids(sections.archived)]).toEqual([
      ["main"], ["star1", "star2"], [["Today", ["paused", "fresh"]], ["This week", ["yesterday"]]], ["wakes"], ["gone", "long-gone"],
    ]);
    expect(groups(threadSections(threads, "fiction", null, NOW))).toEqual([["This week", ["yesterday"]], ["Earlier", ["older"]]]);
  });

  test("On hold shows only the threads on hold, and the open thread stays in sight whatever is chosen", () => {
    expect(groups(threadSections(threads, ON_HOLD, null, NOW))).toEqual([["Today", ["paused"]]]);
    expect(groups(threadSections(threads, "fiction", "midnight", NOW)), "the open thread keeps its place").toEqual([["Today", ["midnight"]], ["This week", ["yesterday"]], ["Earlier", ["older"]]]);
    expect(groups(threadSections(threads, null, "paused", NOW))[0]).toEqual(["Today", ["paused", "fresh", "midnight"]]);
  });

  test("the chips list each tag once, by its first spelling, from threads not archived, most used first, and a chosen filter that is gone falls back to All", () => {
    expect(tagsOf(threads)).toEqual(["work", "Fiction"]);
    expect(tagsOf([thread("a", { tags: ["b", "Beta"] }), thread("b", { tags: ["alpha", "a"] }), thread("c", { tags: ["beta"] })]), "a tie goes by name").toEqual(["Beta", "a", "alpha", "b"]);
    expect(tagsOf([thread("a", { tags: ["b", "B"] }), thread("b", { tags: ["c"] }), thread("c", { tags: ["c"] })]), "a tag counts the threads that have it, once each").toEqual(["c", "b"]);
    expect([hasTag(thread("x", { tags: ["Work"] }), "work"), hasTag(thread("x"), "work")]).toEqual([true, false]);
    const fresh = thread("fresh", { tags: ["work"] });
    const paused = thread("paused", { tags: ["work"], on_hold: true });
    expect([matches(fresh, null), matches(paused, null), matches(paused, ON_HOLD), matches(paused, "WORK"), matches(fresh, ON_HOLD), matches(fresh, "fiction")]).toEqual([true, false, true, true, false, false]);
    expect([shownFilter(threads, "FICTION"), shownFilter(threads, "old tag"), shownFilter(threads, null), shownFilter(threads, ON_HOLD)]).toEqual(["Fiction", null, null, ON_HOLD]);
    expect(shownFilter(threads.filter((each) => each.on_hold !== true), ON_HOLD), "On hold with nothing on hold").toBeNull();
    expect(shownFilter([thread("x", { on_hold: true, archived: "2026-11-02T00:00:00Z" })], ON_HOLD), "an archived thread is not on hold in the list").toBeNull();
  });

  test("Alt and the arrows go through the threads in the order the sidebar draws them, reaching the archived ones only while their group is open", () => {
    expect(ids(threadsOnScreen(threads, null, false, null, NOW))).toEqual(["main", "star1", "star2", "fresh", "midnight", "yesterday", "week", "older", "ancient", "wakes"]);
    expect(ids(threadsOnScreen(threads, "work", false, "long-gone", NOW))).toEqual(["main", "star1", "star2", "paused", "fresh", "yesterday", "wakes", "long-gone"]);
    expect(ids(threadsOnScreen(threads, ON_HOLD, true, null, NOW)).slice(3)).toEqual(["paused", "wakes", "gone", "long-gone"]);
  });

  test("the next unread thread is looked for in every thread, filter or not: home, favorites, then the rest newest first, wakes and the archived last", () => {
    expect(ids(sortThreads(threads))).toEqual(["main", "star1", "star2", "paused", "fresh", "midnight", "yesterday", "week", "older", "ancient", "wakes", "gone", "long-gone"]);
    expect(ids(threadSections([thread("main", { home: true, wakes: true })], null, null, NOW).wakes), "home stays home").toEqual([]);
    expect(ids(threadSections([thread("wakes", { wakes: true, archived: "2026-11-02T00:00:00Z" })], null, null, NOW).wakes), "an archived one is archived").toEqual([]);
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
