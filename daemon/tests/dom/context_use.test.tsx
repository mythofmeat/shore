import { expect, test } from "bun:test";

import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import type { ThreadContextUse, ThreadView } from "../../src/protocol/operations.ts";
import { useApp } from "./app.ts";
import { acting, click, mount } from "./dom.ts";

const app = useApp();
const settle = async () => { await acting(() => Bun.sleep(5)); };

const USE: ThreadContextUse = { thread: "story", turns: 12, context_tokens: 81_400, message_tokens: 52_300, message_budget: 108_000, room: "enough" };
const HOME: ThreadView = { id: "story", created_at: "2026-11-01T00:00:00Z", current: true };

async function chrome(over: Partial<ChromeSnapshot> = {}): Promise<ChromeSnapshot> {
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  return { ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", threads: [HOME], ...over };
}

test("token counts read as they are under a thousand and in thousands above", async () => {
  const { shortTokens } = await import("../../src/browser/chat/context_use.tsx");
  expect([0, 999, 1000, 1499, 1500, 81_400].map(shortTokens)).toEqual(["0", "999", "1k", "1k", "2k", "81k"]);
});

test("how full a thread is counts in whole percents that stop at a hundred, which is also what a prompt that leaves no room comes to", async () => {
  const { contextPercent } = await import("../../src/browser/chat/context_use.tsx");
  const full = (message_tokens: number, message_budget: number) => contextPercent({ message_tokens, message_budget });
  expect([full(0, 100), full(150, 773_000), full(99_900, 100_000), full(100_000, 100_000), full(130_000, 100_000), full(0, 0)]).toEqual([0, 0, 99, 100, 100, 100]);
});

test("the chip shows how full the open thread is and opens the compact dialog, asks again when the thread, its last message, its handover or the connection changes and after a reply, and hides another thread's answer", async () => {
  const { ContextChip, useContextUse } = await import("../../src/browser/chat/context_use.tsx");
  const { conversation } = app.state();
  let answering: ThreadContextUse = USE;
  app.answer((request) => request["name"] === "context_use" ? answering : undefined);
  let opened = 0;
  const open = () => { opened += 1; };
  function Chip({ state, wanted }: { state: ChromeSnapshot; wanted?: boolean }) { return <ContextChip use={useContextUse(state, wanted)} open={open} />; }
  const asked = (since: number) => app.sent(since).filter((request) => request["name"] === "context_use").length;
  let since = app.socket().sent.length;
  const view = await mount(<Chip state={await chrome()} wanted={false} />);
  await settle();
  const chip = () => view.host.querySelector<HTMLButtonElement>("button");
  expect([asked(since), chip() === null], "nothing is asked where there is nothing to show it on").toEqual([0, true]);
  await view.update(<Chip state={await chrome({ character: null, thread: null, threads: [] })} />);
  await settle();
  expect(asked(since), "nor before there is a character").toBe(0);
  await view.update(<Chip state={await chrome()} />);
  await settle();
  const shown = () => [chip()?.textContent, chip()?.title, chip()?.querySelector<HTMLElement>(".budget-chip-bar span")?.style.width];
  expect([asked(since), ...shown()]).toEqual([1, "Context 48%", "Context is 48% full. Compact thread…", "48%"]);
  await click(chip());
  expect(opened).toBe(1);

  since = app.socket().sent.length;
  const replied = { threads: [{ ...HOME, last_active: "2026-11-27T10:00:00Z" }] };
  await view.update(<Chip state={await chrome(replied)} />);
  await settle();
  await view.update(<Chip state={await chrome({ ...replied, status: "reconnecting" })} />);
  await settle();
  expect(asked(since), "a new message asks again, and nothing is asked while away").toBe(1);
  since = app.socket().sent.length;
  await view.update(<Chip state={await chrome({ ...replied, handover: "The lamp is lit." })} />);
  await settle();
  await view.update(<Chip state={await chrome({ ...replied, handover: "The lamp is out." })} />);
  await settle();
  expect(asked(since), "an edited handover takes other room").toBe(2);

  answering = { ...USE, thread: "side", message_tokens: 97_200 };
  since = app.socket().sent.length;
  await view.update(<Chip state={await chrome({ thread: "side" })} />);
  await settle();
  expect([asked(since), chip()?.textContent]).toEqual([1, "Context 90%"]);
  await view.update(<Chip state={await chrome()} />);
  expect(chip() === null, "the side thread's answer isn't shown for story").toBe(true);
  await settle();

  answering = { ...USE, message_tokens: 86_400 };
  since = app.socket().sent.length;
  await acting(() => { void conversation.submit("message", { text: "hello", stream: true, images: [] }).catch(() => undefined); });
  await settle();
  expect(asked(since), "nothing is asked while a reply runs").toBe(0);
  const message = app.sent(since).find((request) => request["type"] === "message");
  await acting(() => { app.socket().receive({ type: "request_finished", rid: message?.["rid"], outcome: "completed" }); });
  await settle();
  expect([asked(since), chip()?.textContent]).toEqual([1, "Context 80%"]);
});

test("the details say how much of the thread's room its messages take, and what the last request came to once it is known", async () => {
  const { ContextLimits } = await import("../../src/browser/chat/context_use.tsx");
  const { context_tokens: _unknown, ...unseen } = USE;
  let answering: ThreadContextUse = unseen;
  app.answer((request) => request["name"] === "context_use" ? answering : undefined);
  const view = await mount(<ContextLimits state={await chrome()} />);
  await settle();
  const rows = () => [...view.host.querySelectorAll(".context-limit")].map((row) => [row.querySelector("dt")?.textContent, row.querySelector("dd")?.textContent, row.querySelector<HTMLElement>(".budget-chip-bar span")?.style.width]);
  expect(rows()).toEqual([["Messages", "52k of 108k tokens", "48%"], ["Turns", "12", undefined]]);
  answering = USE;
  await view.update(<ContextLimits state={await chrome({ threads: [{ ...HOME, last_active: "2026-11-28T10:00:00Z" }] })} />);
  await settle();
  expect(rows()).toEqual([["Messages", "52k of 108k tokens", "48%"], ["Turns", "12", undefined], ["Last request context", "81k tokens", undefined]]);
});

test("a nearly full thread asks to be compacted, a full one says no message goes until it is, and the button opens the compact dialog", async () => {
  const { CompactBanner } = await import("../../src/browser/chat/context_use.tsx");
  const { CONVERSATION_DIALOG_EVENT } = await import("../../src/browser/app/intents.ts");
  const asked: unknown[] = [];
  const hear = (event: Event) => { asked.push((event as CustomEvent<string>).detail); };
  addEventListener(CONVERSATION_DIALOG_EVENT, hear);
  const view = await mount(<CompactBanner state={await chrome()} use={USE} />);
  const banner = () => { const shown = view.host.querySelector(".banner"); return shown === null ? null : [shown.getAttribute("role"), shown.className.trim(), shown.childNodes[0]?.textContent]; };
  const button = () => view.host.querySelector<HTMLButtonElement>("button");
  expect(banner(), "a thread with room says nothing").toBeNull();
  await view.update(<CompactBanner state={await chrome()} use={undefined} />);
  expect(banner()).toBeNull();
  await view.update(<CompactBanner state={await chrome()} use={{ ...USE, room: "little" }} />);
  expect(banner()).toEqual(["status", "banner", "Context is nearly full. Compact this thread to summarize older turns into a handover and free up space."]);
  await click(button());
  expect(asked).toEqual(["compact"]);
  await view.update(<CompactBanner state={await chrome()} use={{ ...USE, room: "none" }} />);
  expect([banner(), button()?.disabled]).toEqual([["alert", "banner halted", "Context is full. Compact this thread before sending another message."], false]);
  await view.update(<CompactBanner state={await chrome({ status: "reconnecting" })} use={{ ...USE, room: "none" }} />);
  expect(button()?.disabled, "compacting needs the connection").toBe(true);
  removeEventListener(CONVERSATION_DIALOG_EVENT, hear);
});

test("a compaction asked for anywhere else shows its banner too, and holds back another, but only in the thread it is in", async () => {
  const { CompactBanner } = await import("../../src/browser/chat/context_use.tsx");
  const { ConversationDialogs } = await import("../../src/browser/chat/dialogs.tsx");
  const work = (kind: "compaction" | "message", character: string, thread: string) => ({ kind, character, thread, started_at: "2026-12-03T14:02:00Z", running_secs: 0 });
  const view = await mount(<CompactBanner state={await chrome({ running: [work("compaction", "ada", "story")] })} use={undefined} />);
  expect(view.host.textContent).toBe("Compacting thread: ada is writing the handover.");
  for (const other of [work("message", "ada", "story"), work("compaction", "ada", "side"), work("compaction", "bo", "story")]) {
    await view.update(<CompactBanner state={await chrome({ running: [other] })} use={undefined} />);
    expect(view.host.textContent).toBe("");
  }
  const dialog = await mount(<ConversationDialogs dialog="compact" state={await chrome({ running: [work("compaction", "ada", "story")] })} close={() => {}} />);
  const compact = () => [...dialog.host.querySelectorAll<HTMLButtonElement>("button")].find((each) => each.textContent === "Compact")?.disabled;
  expect(compact()).toBe(true);
  await dialog.update(<ConversationDialogs dialog="compact" state={await chrome()} close={() => {}} />);
  expect(compact()).toBe(false);
});

test("while a thread is being compacted its banner says who is writing, only in that thread, and goes when the work ends, however it ends", async () => {
  const { CompactBanner } = await import("../../src/browser/chat/context_use.tsx");
  const { subscribeCompacting, whileCompacting } = await import("../../src/browser/chat/compacting.ts");
  let told = 0;
  const stop = subscribeCompacting(() => { told += 1; });
  const here = await mount(<CompactBanner state={await chrome()} use={{ ...USE, room: "none" }} />);
  const there = await mount(<CompactBanner state={await chrome({ thread: "side" })} use={undefined} />);
  const work = Promise.withResolvers<string>();
  let ended: unknown;
  await acting(() => { whileCompacting({ character: "ada", thread: "story" }, () => work.promise).catch((error: unknown) => { ended = error; }); });
  expect([here.host.textContent, there.host.textContent]).toEqual(["Compacting thread: ada is writing the handover.", ""]);
  await acting(() => { work.reject(new Error("overloaded")); });
  await settle();
  expect([String(ended), here.host.querySelector(".banner")?.getAttribute("role")]).toEqual(["Error: overloaded", "alert"]);
  stop();
  await acting(async () => { await whileCompacting({ character: "ada", thread: "story" }, () => Promise.resolve()); });
  expect(told, "once as it starts and once as it ends, and nothing once no longer listening").toBe(2);
});
