import { afterEach, expect, test } from "bun:test";

import type { SegmentSummary } from "../../src/protocol/operations.ts";
import type { Message } from "../../src/protocol/types.ts";
import { useApp } from "./app.ts";
import { acting, button, click, mount, type } from "./dom.ts";

const app = useApp();
const settle = async (ms = 5) => { await acting(() => Bun.sleep(ms)); };
let revision = Date.now();
const AT = "2026-11-12T10:00:00.000Z";
const message = (id: string, role: "user" | "assistant" = "assistant"): Message => ({ msg_id: id, role, content: `said ${id}`, content_blocks: [{ type: "text", text: `said ${id}` }], images: [], timestamp: AT });
const segment = (index: number, handover: string | null = null): SegmentSummary => ({ index, first_message_at: AT, last_message_at: AT, compacted_at: AT, turn_count: 2, excluded: false, label: null, note: null, memory_before: null, memory_after: null, handover });

async function history(extra: Record<string, unknown> = {}): Promise<void> {
  revision += 1;
  await acting(() => { app.socket().receive({ type: "history", messages: [message("m_1", "user"), message("m_2")], config: {}, revision, selected_character: "ada", selected_thread: "story", ...extra }); });
}

afterEach(async () => {
  app.state().workspace.closeSegment();
  await history();
});

async function transcript(readOnly = false) {
  const { Transcript } = await import("../../src/browser/chat/Transcript.tsx");
  const view = await mount(<Transcript character="ada" mobile={false} readOnly={readOnly} />);
  await settle();
  const cards = () => [...view.host.querySelectorAll<HTMLDetailsElement>(".handover-card > details")];
  return { ...view, cards, told: () => cards().map((card) => [card.querySelector(".handover-card-detail")?.textContent, card.open, card.querySelector(".handover-card-body")?.textContent?.trim()]) };
}

const dialog = () => document.body.querySelector("dialog");
const edits = (since: number) => app.sent(since).filter((request) => request["name"] === "segments").map((request) => request["args"]);

test("a compacted thread starts with its handover, open and shown as written, and a thread that was never compacted has none and no way to add one", async () => {
  const view = await transcript();
  await history();
  expect([view.cards().length, view.host.querySelector(".segment-edge") === null]).toEqual([0, true]);
  await history({ previous_segment: segment(2), handover: "The lamp is **lit**." });
  expect(view.told()).toEqual([["Summary provided to ada in place of earlier compacted turns", false, "The lamp is lit."]]);
  expect(view.cards()[0]?.querySelector("strong")?.textContent).toBe("lit");
  expect(view.cards()[0]?.querySelector("summary svg")?.getAttribute("width")).toBe("18");
  await history({ handover: "They forked by the lamp." });
  expect([view.told().length, view.host.querySelector(".segment-link") === null, view.host.querySelector(".divider")?.textContent], "a fork has a handover with no segment before it").toEqual([1, true, "Context starts here"]);
});

test("the handover can be edited in place, cleared by leaving it empty, and is kept on screen with why when saving it fails", async () => {
  const view = await transcript();
  await history({ previous_segment: segment(2), handover: "The lamp is lit." });
  const edit = async () => { await click(button(view.host, "Edit")); };
  const field = () => dialog()?.querySelector("textarea");
  await edit();
  expect([dialog()?.querySelector("h2")?.textContent, field()?.value, field()?.getAttribute("rows"), button(document.body, "Save").disabled]).toEqual(["Edit handover", "The lamp is lit.", "16", true]);
  await type(field(), " The lamp is lit. ");
  expect(button(document.body, "Save").disabled, "space around it is no change").toBe(true);

  app.answer((request) => { if (request["name"] === "segments") throw new Error("the archive is busy"); return undefined; });
  await type(field(), "\nThe lamp is out.\n");
  let since = app.socket().sent.length;
  await click(button(document.body, "Save"));
  await settle();
  expect([edits(since), dialog()?.querySelector("[role=alert]")?.textContent, field()?.value]).toEqual([[{ action: "handover", value: "The lamp is out." }], "the archive is busy", "\nThe lamp is out.\n"]);

  app.answer((request) => request["name"] === "segments" ? { character: "ada", thread: "story", action: "handover", index: 2, handover: null } : undefined);
  await type(field(), "  ");
  since = app.socket().sent.length;
  await click(button(document.body, "Save"));
  await settle();
  expect([edits(since), dialog() === null]).toEqual([[{ action: "handover", value: null }], true]);
  await view.unmount();
});

test("a compacted thread without a handover offers to add one, unless nothing can be written in it, and neither works while away", async () => {
  app.answer((request) => request["name"] === "segments" ? { character: "ada", thread: "story", action: "handover", index: 2, handover: "The lamp is lit." } : undefined);
  const view = await transcript();
  await history({ previous_segment: segment(2) });
  const since = app.socket().sent.length;
  expect(dialog() === null).toBe(true);
  await click(button(view.host, "Add handover"));
  expect([dialog()?.querySelector("h2")?.textContent, button(document.body, "Save").disabled]).toEqual(["Add handover", true]);
  await type(dialog()?.querySelector("textarea"), "The lamp is lit.");
  await click(button(document.body, "Save"));
  await settle();
  expect([edits(since), dialog() === null]).toEqual([[{ action: "handover", value: "The lamp is lit." }], true]);
  await view.unmount();

  const kept = await transcript(true);
  expect([...kept.host.querySelectorAll(".segment-edge button")].map((each) => each.textContent)).toEqual(["View"]);
  await history({ previous_segment: segment(2), handover: "The lamp is lit." });
  expect([kept.told().length, [...kept.host.querySelectorAll(".segment-edge button")].map((each) => each.textContent)]).toEqual([1, ["View"]]);
  await kept.unmount();

  const { AddHandover, HandoverCard } = await import("../../src/browser/chat/handover.tsx");
  const away = await mount(<><AddHandover ready={false} /><HandoverCard title="Handover" detail="" text="Lit." edit={{ ready: false }} /></>);
  expect([button(away.host, "Add handover").disabled, button(away.host, "Edit").disabled, away.host.querySelector("details")?.open]).toEqual([true, true, false]);
});

test("an older segment shows the handover its turns opened with and the one written when they were compacted, folded and not editable, and the first only once nothing earlier is left to load", async () => {
  let more = true;
  app.answer((request) => request["name"] === "history_page"
    ? { messages: [message("s_1", "user")], cursor: 0, next_before: 7, has_more_before: more, total_turns: 9, handover: "They met by the lamp.", segment: segment(2, "The lamp is lit."), previous_segment: segment(1), next_segment: null }
    : undefined);
  const view = await transcript();
  await history({ previous_segment: segment(2), handover: "The lamp is lit." });
  await acting(async () => { await app.state().workspace.openSegment(2); });
  await settle();
  const written = ["Handover generated when this segment was compacted", false, "The lamp is lit."];
  expect(view.told()).toEqual([written]);
  more = false;
  await acting(async () => { await app.state().workspace.openSegment(2); });
  await settle();
  expect(view.told()).toEqual([["Handover at the start of this segment", false, "They met by the lamp."], written]);
  expect([...view.host.querySelectorAll(".handover-card button")]).toHaveLength(0);
});
