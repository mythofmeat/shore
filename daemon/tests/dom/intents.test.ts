import { expect, test } from "bun:test";

import { CONVERSATION_DIALOG_EVENT, EFFORT_MENU_EVENT, THREAD_DIALOG_EVENT, openConversationDialog, openEffortMenu, openThreadDialog, requestConfigSearch, takeConfigSearch } from "../../src/browser/app/intents.ts";

test("dialogs and menus are asked for by events, and a configuration search is taken once", () => {
  const heard: [string, unknown][] = [];
  const names = [CONVERSATION_DIALOG_EVENT, EFFORT_MENU_EVENT, THREAD_DIALOG_EVENT];
  const listener = (event: Event) => { heard.push([event.type, (event as CustomEvent).detail]); };
  for (const name of names) addEventListener(name, listener);
  try {
    openConversationDialog("rename");
    openEffortMenu();
    openThreadDialog("fork", "story");
    openThreadDialog("archive", "side", "lamp");
    expect(heard).toEqual([
      [CONVERSATION_DIALOG_EVENT, "rename"],
      [EFFORT_MENU_EVENT, null],
      [THREAD_DIALOG_EVENT, { kind: "fork", threads: ["story"] }],
      [THREAD_DIALOG_EVENT, { kind: "archive", threads: ["side", "lamp"] }],
    ]);
    requestConfigSearch("heartbeat");
    expect(takeConfigSearch()).toBe("heartbeat");
    expect(takeConfigSearch()).toBe("");
  } finally {
    for (const name of names) removeEventListener(name, listener);
  }
});
