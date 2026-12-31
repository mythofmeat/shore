import { expect, spyOn, test } from "bun:test";

import { HOLD, useApp } from "./app.ts";
import { acting, mount, type } from "./dom.ts";

const app = useApp();

async function submit(host: ParentNode): Promise<Event> {
  const event = new Event("submit", { bubbles: true, cancelable: true });
  await acting(async () => { host.querySelector("form")?.dispatchEvent(event); await Bun.sleep(5); });
  return event;
}

test("a new character is created under its trimmed name and chosen, the chat comes back and the dialog closes, and a refusal stays in the dialog until the next try", async () => {
  const { NewCharacterDialog } = await import("../../src/browser/sidebar/dialogs.tsx");
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const shown = spyOn(toasts, "show");
  app.restores.push(() => { shown.mockRestore(); });
  let creating: () => unknown = () => { throw new Error("bo already exists"); };
  app.answer((request) => request["name"] === "create_character" ? creating() : request["name"] === "switch_character" ? { character: "bo", changed: true } : undefined);
  location.hash = "#settings/characters";
  let closed = 0;
  const view = await mount(<NewCharacterDialog close={() => { closed += 1; }} />);
  const create = () => {
    const found = view.host.querySelector<HTMLButtonElement>("button[type=submit]");
    return [found?.textContent, found?.disabled];
  };
  const alert = () => view.host.querySelector("[role=alert]")?.textContent ?? null;
  const asked = (since: number) => app.sent(since).filter((request) => request["type"] === "command").map((request) => [request["name"], request["args"]]);

  expect([create(), alert(), view.host.querySelector("textarea")?.getAttribute("rows")]).toEqual([["Create", true], null, "4"]);
  await type(view.host.querySelector("input"), "   ");
  expect(create()).toEqual(["Create", true]);
  await type(view.host.querySelector("input"), "  bo  ");
  expect(create()).toEqual(["Create", false]);
  let since = app.socket().sent.length;
  expect((await submit(view.host)).defaultPrevented).toBe(true);
  expect([asked(since), alert(), create(), closed]).toEqual([[["create_character", { name: "bo" }]], "bo already exists", ["Create", false], 0]);

  await type(view.host.querySelector("textarea"), " You are Bo.\n");
  creating = () => HOLD;
  since = app.socket().sent.length;
  await submit(view.host);
  expect([alert(), create()]).toEqual([null, ["Creating…", true]]);
  const held = app.sent(since).find((request) => request["name"] === "create_character");
  expect(held?.["args"], "the prompt that was typed goes with the name").toEqual({ name: "bo", prompt: "You are Bo." });
  await acting(async () => {
    app.socket().receive({ type: "command_output", rid: held?.["rid"], name: "create_character", data: { character: "bo", workspace_dir: "/ws/bo", config_dir: "/cfg/bo" } });
    app.socket().receive({ type: "request_finished", rid: held?.["rid"], outcome: "completed" });
    await Bun.sleep(5);
  });
  expect([asked(since).map(([name]) => name), asked(since).at(-1), location.hash, shown.mock.calls, closed]).toEqual([
    ["create_character", "list_threads", "list_projects", "list_reminders", "discover_operations", "list_characters", "all_threads", "switch_character"], ["switch_character", { name: "bo" }], "", [["Created bo"]], 1,
  ]);
  await view.unmount();
});
