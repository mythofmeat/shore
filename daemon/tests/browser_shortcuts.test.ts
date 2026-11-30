import { describe, expect, test } from "bun:test";

import { ACTIONS, DEFAULT_BINDINGS, KEY_BINDINGS_KEY, adjacent, assign, bindingsFrom, boxAction, chordOf, chordParts, chordText, currentBindings, globalAction, keyLabel, nextUnread, paletteMatches, parseChord, refusal, shortcutRows, storedBindings, type Bindings, type KeyInput, type ShortcutRow } from "../src/browser/app/shortcuts.ts";

const key = (pressed: string, modifiers: Partial<Omit<KeyInput, "key">> = {}): KeyInput =>
  ({ key: pressed, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...modifiers });

async function macShortcuts(tag: string): Promise<typeof import("../src/browser/app/shortcuts.ts")> {
  return await import(`../src/browser/app/shortcuts.ts?${tag}`) as typeof import("../src/browser/app/shortcuts.ts");
}

const only = (changes: Partial<Record<keyof Bindings, readonly string[]>>): Bindings => ({ ...DEFAULT_BINDINGS, ...changes });

describe("a key press as a chord", () => {
  test("names the held modifiers in one order, then the key, with letters in capitals", () => {
    expect(chordOf(key("k", { ctrlKey: true }), false)).toBe("Mod+K");
    expect(chordOf(key("O", { ctrlKey: true, shiftKey: true }), false)).toBe("Mod+Shift+O");
    expect(chordOf(key("ArrowDown", { altKey: true, shiftKey: true }), false)).toBe("Alt+Shift+ArrowDown");
    expect(chordOf(key("k", { ctrlKey: true, altKey: true, shiftKey: true }), false)).toBe("Mod+Alt+Shift+K");
    expect(chordOf(key("Escape"), false)).toBe("Escape");
    expect(chordOf(key(" "), false)).toBe("Space");
    expect(chordOf(key(" ", { shiftKey: true }), false)).toBe("Shift+Space");
  });

  test("leaves Shift out when the character already shows it", () => {
    expect(chordOf(key("?", { shiftKey: true }), false)).toBe("?");
    expect(chordOf(key("/", { ctrlKey: true, shiftKey: true }), false)).toBe("Mod+/");
    expect(chordOf(key("1", { shiftKey: true }), false)).toBe("1");
    expect(chordOf(key("é", { shiftKey: true }), false)).toBe("Shift+É");
    expect(chordOf(key("😀", { shiftKey: true }), false)).toBe("😀");
  });

  test("is Command on a Mac, where Control is a key of its own, and Control elsewhere, where the Windows key makes no chord", () => {
    expect(chordOf(key("k", { metaKey: true }), true)).toBe("Mod+K");
    expect(chordOf(key("k", { ctrlKey: true }), true)).toBe("Ctrl+K");
    expect(chordOf(key("k", { metaKey: true, ctrlKey: true }), true)).toBe("Mod+Ctrl+K");
    expect(chordOf(key("k", { metaKey: true }), false)).toBeUndefined();
    expect(chordOf(key("k", { metaKey: true, ctrlKey: true }), false)).toBeUndefined();
  });

  test("with Option held on a Mac, a letter is the letter on the key rather than the character Option types", () => {
    expect(chordOf(key("ø", { code: "KeyO", altKey: true }), true)).toBe("Alt+O");
    expect(chordOf(key("ø", { code: "KeyO" }), true)).toBe("Ø");
    expect(chordOf(key("¡", { code: "Digit1", altKey: true }), true)).toBe("Alt+¡");
    expect(chordOf(key("ArrowUp", { code: "ArrowUp", altKey: true }), true)).toBe("Alt+ArrowUp");
  });

  test("isn't made by a modifier alone, by Tab, or by a key the browser can't name", () => {
    for (const pressed of ["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock", "Tab", "Dead", "Unidentified", "Process", ""]) expect(chordOf(key(pressed, { ctrlKey: true }), false), pressed).toBeUndefined();
  });
});

describe("a chord as written", () => {
  test("is read back the way a key press would make it, with the modifiers in any order", () => {
    expect(parseChord("Mod+K", false)).toBe("Mod+K");
    expect(parseChord("Shift+Mod+o", false)).toBe("Mod+Shift+O");
    expect(parseChord("Alt+Shift+ArrowDown", true)).toBe("Alt+Shift+ArrowDown");
    expect(parseChord("Mod+Shift+/", false)).toBe("Mod+/");
    expect(parseChord("Mod++", false)).toBe("Mod++");
    expect(parseChord("+", false)).toBe("+");
    expect(parseChord("Space", false)).toBe("Space");
    expect(parseChord("Shift+Space", false)).toBe("Shift+Space");
  });

  test("keeps Control apart from Command on a Mac, and makes it the same as Mod elsewhere", () => {
    expect([parseChord("Ctrl+K", true), parseChord("Ctrl+K", false)]).toEqual(["Ctrl+K", "Mod+K"]);
    expect([parseChord("Mod+Ctrl+K", true), parseChord("Mod+Ctrl+K", false)]).toEqual(["Mod+Ctrl+K", "Mod+K"]);
    expect([parseChord("Mod+K", true), parseChord("Alt+K", true)]).toEqual(["Mod+K", "Alt+K"]);
  });

  test("is no chord when it has spaces around the key, no key, or a key that makes none", () => {
    for (const written of [" K", "Mod+ K", "K ", "Mod+", "Tab", "Shift", "Mod+Shift"]) expect(parseChord(written, false), written).toBeUndefined();
  });

  test("shows each part as it is written on the key", () => {
    expect(chordParts("Mod+Shift+O", false)).toEqual(["Ctrl", "Shift", "O"]);
    expect(chordParts("Mod+Shift+O", true)).toEqual(["⌘", "Shift", "O"]);
    expect(chordParts("Mod+Ctrl+Alt+ArrowUp", true)).toEqual(["⌘", "Ctrl", "Alt", "↑"]);
    expect(chordText("Alt+Shift+ArrowDown", false)).toBe("Alt+Shift+↓");
    expect(chordText("Mod++", false)).toBe("Ctrl++");
    expect(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Escape", "PageUp", "PageDown", "Home", "Space", "?"].map((name) => keyLabel(name, false))).toEqual(["↑", "↓", "←", "→", "Esc", "PgUp", "PgDn", "Home", "Space", "?"]);
    expect([keyLabel("Mod"), keyLabel("Shift")]).toEqual(["Ctrl", "Shift"]);
  });
});

describe("the bindings kept for the user", () => {
  test("start as each shortcut's first keys, and nothing kept, or nothing readable, leaves them so", () => {
    expect(ACTIONS.map((action) => [action.id, DEFAULT_BINDINGS[action.id]])).toEqual([
      ["palette", ["Mod+K"]], ["focus", ["Mod+/"]], ["new-thread", ["Mod+Shift+O"]], ["previous-thread", ["Alt+ArrowUp"]], ["next-thread", ["Alt+ArrowDown"]],
      ["next-unread-thread", ["Alt+Shift+ArrowDown"]], ["later", ["Mod+Shift+L"]], ["sidebar", ["Mod+\\"]], ["settings", ["Mod+,"]], ["help", ["?"]],
      ["edit-last", ["ArrowUp"]], ["previous-response", ["ArrowLeft"]], ["next-response", ["ArrowRight"]], ["stop", ["Escape"]],
    ]);
    for (const stored of [null, "", "not json", "null", "7", "\"text\"", "[[\"Mod+P\"]]", "{\"nothing\": [\"Mod+P\"]}", "{\"palette\": \"Mod+P\"}"]) expect(bindingsFrom(stored, false), String(stored)).toEqual(DEFAULT_BINDINGS);
  });

  test("take a shortcut's keys from what was kept, once each, leaving out what makes no chord or can't be bound there", () => {
    expect(bindingsFrom(JSON.stringify({ palette: ["Ctrl+p", 5, "Mod+P", " bad", "Mod+Enter"] }), false)).toEqual(only({ palette: ["Mod+P"] }));
    expect(bindingsFrom(JSON.stringify({ stop: ["A", "Shift+B", "Alt+S"] }), false)).toEqual(only({ stop: ["Alt+S"] }));
    expect(bindingsFrom(JSON.stringify({ help: ["H"] }), false)).toEqual(only({ help: ["H"] }));
    expect(bindingsFrom(JSON.stringify({ palette: [] }), false)).toEqual(only({ palette: [] }));
    expect(bindingsFrom(JSON.stringify({ palette: ["Ctrl+P"] }), true)).toEqual(only({ palette: ["Ctrl+P"] }));
  });

  test("give a key another shortcut was kept with to that one, away from the shortcut it first belonged to", () => {
    expect(bindingsFrom(JSON.stringify({ focus: ["Mod+K"] }), false)).toEqual(only({ focus: ["Mod+K"], palette: [] }));
    expect(bindingsFrom(JSON.stringify({ stop: ["ArrowUp"], focus: ["Mod+K"] }), false)).toEqual(only({ stop: ["ArrowUp"], "edit-last": [], focus: ["Mod+K"], palette: [] }));
  });

  test("are kept as only the shortcuts whose keys changed, and as nothing once all are back", () => {
    expect(storedBindings(DEFAULT_BINDINGS)).toBe("");
    expect(storedBindings(only({ palette: ["Mod+P"], stop: [] }))).toBe(JSON.stringify({ palette: ["Mod+P"], stop: [] }));
    expect(storedBindings(only({ palette: ["Mod+K", "Mod+P"] }))).toBe(JSON.stringify({ palette: ["Mod+K", "Mod+P"] }));
    const kept = storedBindings(only({ focus: ["Mod+K"], palette: [] }));
    expect(bindingsFrom(kept, false)).toEqual(only({ focus: ["Mod+K"], palette: [] }));
  });

  test("are read from this browser's copy each time they're asked for", () => {
    const stored = new Map<string, string>();
    const had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (name: string) => stored.get(name) ?? null, setItem: (name: string, value: string) => { stored.set(name, value); } } });
    try {
      expect(currentBindings()).toEqual(DEFAULT_BINDINGS);
      stored.set(KEY_BINDINGS_KEY, JSON.stringify({ palette: ["Mod+P"] }));
      expect(currentBindings().palette).toEqual(["Mod+P"]);
    } finally {
      if (had === undefined) Reflect.deleteProperty(globalThis, "localStorage"); else Object.defineProperty(globalThis, "localStorage", had);
    }
  });
});

describe("changing a shortcut's keys", () => {
  test("takes the keys from any other shortcut that had them, and says which", () => {
    expect(assign(DEFAULT_BINDINGS, "focus", ["Mod+K"])).toEqual({ bindings: only({ focus: ["Mod+K"], palette: [] }), from: ["palette"] });
    expect(assign(DEFAULT_BINDINGS, "palette", ["Mod+K"])).toEqual({ bindings: DEFAULT_BINDINGS, from: [] });
    expect(assign(DEFAULT_BINDINGS, "palette", [])).toEqual({ bindings: only({ palette: [] }), from: [] });
    expect(assign(only({ focus: ["Mod+K", "Mod+J"] }), "help", ["Mod+J"])).toEqual({ bindings: only({ focus: ["Mod+K"], help: ["Mod+J"] }), from: ["focus"] });
  });

  test("can't use Enter anywhere, or a key that types text in the message box", () => {
    expect(refusal("Anywhere", "Enter", false)).toBe("Enter can’t be a shortcut: Enter sends messages, starts new lines and presses buttons.");
    expect(refusal("Message box", "Mod+Enter", false)).toBe("Ctrl+Enter can’t be a shortcut: Enter sends messages, starts new lines and presses buttons.");
    expect(refusal("Message box", "Shift+Enter", true)).toBe("Shift+Enter can’t be a shortcut: Enter sends messages, starts new lines and presses buttons.");
    for (const chord of ["A", "Shift+A", "Space", "Shift+Space", "?"]) expect(refusal("Message box", chord, false), chord).toBe(`${chordText(chord, false)} types text in the message box, so it can’t be a shortcut there.`);
    for (const chord of ["Alt+A", "Mod+Space", "ArrowUp", "Shift+ArrowUp", "Escape", "F2"]) expect(refusal("Message box", chord, false), chord).toBeUndefined();
    for (const chord of ["A", "Space", "?", "ArrowUp"]) expect(refusal("Anywhere", chord, false), chord).toBeUndefined();
  });
});

describe("keys that work anywhere", () => {
  test("each action has its own combination, and an extra modifier makes it something else", () => {
    const cases: [KeyInput, ReturnType<typeof globalAction>][] = [
      [key("k", { ctrlKey: true }), "palette"],
      [key("K", { ctrlKey: true }), "palette"],
      [key("k", { ctrlKey: true, shiftKey: true }), undefined],
      [key("k", { ctrlKey: true, altKey: true }), undefined],
      [key("k", { metaKey: true }), undefined],
      [key("/", { ctrlKey: true }), "focus"],
      [key("/", { ctrlKey: true, shiftKey: true }), "focus"],
      [key("/", { ctrlKey: true, altKey: true }), undefined],
      [key("O", { ctrlKey: true, shiftKey: true }), "new-thread"],
      [key("o", { ctrlKey: true, shiftKey: true }), "new-thread"],
      [key("L", { ctrlKey: true, shiftKey: true }), "later"],
      [key("l", { ctrlKey: true }), undefined],
      [key("l", { shiftKey: true }), undefined],
      [key("l", { ctrlKey: true, shiftKey: true, altKey: true }), undefined],
      [key("o", { ctrlKey: true }), undefined],
      [key("\\", { ctrlKey: true }), "sidebar"],
      [key(",", { ctrlKey: true }), "settings"],
      [key("ArrowUp", { altKey: true }), "previous-thread"],
      [key("ArrowUp", { altKey: true, ctrlKey: true }), undefined],
      [key("ArrowUp", { altKey: true, shiftKey: true }), undefined],
      [key("ArrowDown", { altKey: true }), "next-thread"],
      [key("ArrowDown", { altKey: true, shiftKey: true }), "next-unread-thread"],
      [key("ArrowDown", { altKey: true, shiftKey: true, ctrlKey: true }), undefined],
      [key("ArrowDown"), undefined],
      [key("ArrowUp"), undefined],
      [key("Escape"), undefined],
      [key("?"), "help"],
      [key("?", { shiftKey: true }), "help"],
      [key("?", { ctrlKey: true }), undefined],
      [key("?", { altKey: true }), undefined],
      [key("a"), undefined],
      [key("Shift"), undefined],
    ];
    for (const [pressed, action] of cases) expect(globalAction(pressed, false, DEFAULT_BINDINGS, false), JSON.stringify(pressed)).toBe(action);
    expect(globalAction(key("k", { ctrlKey: true }), false), "with the kept defaults and this platform").toBe("palette");
  });

  test("while typing, only a chord with Control, Command or Alt in it is a shortcut", () => {
    const typing = only({ help: ["Shift+H"], later: ["Alt+L"] });
    expect(globalAction(key("?"), true, DEFAULT_BINDINGS, false), "a question mark while typing is just text").toBeUndefined();
    expect(globalAction(key("H", { shiftKey: true }), true, typing, false)).toBeUndefined();
    expect(globalAction(key("H", { shiftKey: true }), false, typing, false)).toBe("help");
    expect(globalAction(key("k", { ctrlKey: true }), true, DEFAULT_BINDINGS, false)).toBe("palette");
    expect(globalAction(key("k", { metaKey: true }), true, DEFAULT_BINDINGS, true)).toBe("palette");
    expect(globalAction(key("l", { altKey: true }), true, typing, false)).toBe("later");
  });

  test("follow the keys the user chose, and leave the message box's keys to it", () => {
    const moved = only({ focus: ["Mod+K"], palette: ["Mod+P"], stop: ["Alt+S"] });
    expect(globalAction(key("k", { ctrlKey: true }), false, moved, false)).toBe("focus");
    expect(globalAction(key("p", { ctrlKey: true }), false, moved, false)).toBe("palette");
    expect(globalAction(key("s", { altKey: true }), false, moved, false)).toBeUndefined();
    expect(globalAction(key("k", { ctrlKey: true }), false, only({ palette: [] }), false)).toBeUndefined();
  });
});

describe("keys in the message box", () => {
  test("edit, move between responses and stop, with the keys the user chose, and nothing that works anywhere", () => {
    expect([key("ArrowUp"), key("ArrowLeft"), key("ArrowRight"), key("Escape")].map((pressed) => boxAction(pressed, DEFAULT_BINDINGS, false))).toEqual(["edit-last", "previous-response", "next-response", "stop"]);
    expect([key("ArrowUp", { altKey: true }), key("Escape", { shiftKey: true }), key("k", { ctrlKey: true }), key("Control")].map((pressed) => boxAction(pressed, DEFAULT_BINDINGS, false))).toEqual([undefined, undefined, undefined, undefined]);
    const moved = only({ stop: ["Mod+."], "edit-last": ["Alt+ArrowUp"], "previous-thread": [] });
    expect([key(".", { ctrlKey: true }), key("Escape"), key("ArrowUp", { altKey: true })].map((pressed) => boxAction(pressed, moved, false))).toEqual(["stop", undefined, "edit-last"]);
    expect(boxAction(key("ArrowUp"))).toBe("edit-last");
  });
});

describe("the shortcut list", () => {
  test("has the shortcuts anywhere, then the message box's with how to send, then the browser's own scrolling", () => {
    const expected: ShortcutRow[] = [
      ...ACTIONS.filter((action) => action.where === "Anywhere").map((action): ShortcutRow => ({ id: action.id, description: action.description, where: "Anywhere", keys: action.keys })),
      { description: "Send (Shift+Enter for a new line)", where: "Message box", keys: ["Enter"], fixed: "Set by Enter sends" },
      { id: "edit-last", description: "Edit your last message when the box is empty", where: "Message box", keys: ["ArrowUp"] },
      { id: "previous-response", description: "Previous response when the box is empty", where: "Message box", keys: ["ArrowLeft"] },
      { id: "next-response", description: "Next response when the box is empty, or a new one after the last", where: "Message box", keys: ["ArrowRight"] },
      { id: "stop", description: "Stop a response, or move focus to the thread", where: "Message box", keys: ["Escape"] },
      { description: "Scroll the thread", where: "Thread", keys: ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"], fixed: "Your browser’s own scrolling keys" },
    ];
    expect(shortcutRows(DEFAULT_BINDINGS, true)).toEqual(expected);
  });

  test("says how to send for the way the box is set to send, speaks of modes for vim, and shows the keys chosen", () => {
    const rows = (enterSends: boolean, vim: boolean) => shortcutRows(only({ stop: ["Alt+S"] }), enterSends, vim);
    expect(rows(false, false).find((row) => row.fixed === "Set by Enter sends")).toEqual({ description: "Send (Enter for a new line)", where: "Message box", keys: ["Mod+Enter"], fixed: "Set by Enter sends" });
    expect(rows(true, true).filter((row) => row.where === "Message box").map((row) => [row.description, row.keys])).toEqual([
      ["Send in insert mode (Shift+Enter for a new line)", ["Enter"]],
      ["Edit your last message when the box is empty, in insert mode", ["ArrowUp"]],
      ["Previous response when the box is empty, in insert mode", ["ArrowLeft"]],
      ["Next response when the box is empty, or a new one after the last, in insert mode", ["ArrowRight"]],
      ["Stop a response, or move focus to the thread, in insert mode (Esc itself switches to normal mode)", ["Alt+S"]],
    ]);
    expect(rows(false, true).find((row) => row.fixed === "Set by Enter sends")?.description).toBe("Send from any mode (Enter adds a new line in insert mode)");
    expect(rows(true, true).filter((row) => row.where !== "Message box")).toEqual(rows(true, false).filter((row) => row.where !== "Message box"));
  });
});

describe("moving between threads", () => {
  const threads = [{ id: "main", unread: 0 }, { id: "a", unread: 2 }, { id: "b" }, { id: "c", unread: 1 }];

  test("the next unread thread is found going forward and around, never the current one", () => {
    expect(nextUnread(threads, "main")).toBe("a");
    expect(nextUnread(threads, "a")).toBe("c");
    expect(nextUnread(threads, "c")).toBe("a");
    expect(nextUnread(threads, "elsewhere"), "an unknown thread starts from the top").toBe("a");
    expect(nextUnread([{ id: "a", unread: 3 }], "a")).toBeUndefined();
    expect(nextUnread([{ id: "a" }, { id: "b", unread: 0 }], "a")).toBeUndefined();
    expect(nextUnread([], null)).toBeUndefined();
    expect(nextUnread([{ id: "a" }, { id: "b" }, { id: "c", unread: 1 }], null), "with nothing open the last thread is reached too").toBe("c");
  });

  test("stepping wraps around both ends, and with nothing current starts from the edge", () => {
    const items = ["a", "b", "c"];
    expect(adjacent(items, "b", 1)).toBe("c");
    expect(adjacent(items, "c", 1)).toBe("a");
    expect(adjacent(items, "a", -1)).toBe("c");
    expect(adjacent(items, undefined, 1)).toBe("a");
    expect(adjacent(items, undefined, -1), "from before the start").toBe("b");
    expect(adjacent([], "a", 1)).toBeUndefined();
    expect(adjacent(["only"], "only", 1), "one item steps to itself").toBe("only");
  });

  test("on a Mac the modifier is Command, from the keyboard and in the labels", async () => {
    const platform = Object.getOwnPropertyDescriptor(navigator, "platform");
    Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
    try {
      const mac = await macShortcuts("mac");
      expect([mac.keyLabel("Mod"), mac.chordText("Mod+K"), mac.chordOf(key("k", { metaKey: true }))]).toEqual(["⌘", "⌘+K", "Mod+K"]);
      expect([mac.globalAction(key("k", { metaKey: true }), false), mac.globalAction(key("k", { ctrlKey: true }), false)]).toEqual(["palette", undefined]);
      expect([mac.parseChord("Ctrl+K"), mac.bindingsFrom(JSON.stringify({ palette: ["Ctrl+K"] })).palette, mac.refusal("Anywhere", "Mod+Enter"), mac.boxAction(key("ArrowUp"))]).toEqual(["Ctrl+K", ["Ctrl+K"], "⌘+Enter can’t be a shortcut: Enter sends messages, starts new lines and presses buttons.", "edit-last"]);
    } finally {
      if (platform === undefined) Reflect.deleteProperty(navigator, "platform"); else Object.defineProperty(navigator, "platform", platform);
    }
  });
});

describe("the command palette", () => {
  test("lists every command whose label or detail holds all the words typed, in any case", () => {
    const commands = [{ label: "New thread" }, { label: "Open settings", detail: "Appearance and keys" }, { label: "Rename thread", detail: "Give it a name" }];
    expect(paletteMatches(commands, "")).toEqual([0, 1, 2]);
    expect(paletteMatches(commands, "  THREAD ")).toEqual([0, 2]);
    expect(paletteMatches(commands, "thread name")).toEqual([2]);
    expect(paletteMatches(commands, "keys settings")).toEqual([1]);
    expect(paletteMatches(commands, "nothing")).toEqual([]);
  });
});
