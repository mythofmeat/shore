import { expect, test } from "bun:test";

import type { Message } from "../../src/protocol/types.ts";
import { HOLD, useApp } from "./app.ts";
import { HISTORY, LISTING } from "./daemon.ts";
import { acting, button, click, mount } from "./dom.ts";
import { iconsIn } from "./icons.tsx";

const app = useApp();
const settle = async (ms = 5) => { await acting(() => Bun.sleep(ms)); };
const AT = "2026-11-12T10:00:00.000Z";
const said = (msg_id: string, role: Message["role"], more: Partial<Message> = {}): Message => ({ msg_id, role, content: msg_id, content_blocks: [{ type: "text", text: msg_id }], images: [], timestamp: AT, ...more });
const ASKED = said("m_ask", "user");
let revision = Date.now();

const login = (name: string, more: Record<string, unknown> = {}) => ({
  name, kind: "login", enabled: true, standing: "works", detail: null, hint: null, env: null, checked_at: null, pinned: false, in_use: false, warn_on_fallback: false, limit: null, usage: null, windows: [], ...more,
});
const provider = (name: string, credentials: unknown[]) => ({
  name, enabled: true, sdk: name, base_url: null, discovery_enabled: true, keys: [], ignore_models: [], subscription: true, no_auth: false, selection: "manual", pinned: null, credentials, cache: { present: false, models: 0, visible: 0, hidden: 0, fetched_at: null },
});

async function history(messages: Message[], thread = "story"): Promise<void> {
  revision += 1;
  await acting(async () => { app.socket().receive({ ...HISTORY, messages, revision, config: { active_model: "claude:opus" }, selected_thread: thread }); await Bun.sleep(5); });
}

async function transcript({ readOnly = false, messages = [ASKED], logins = [login("work", { in_use: true })] }: { readOnly?: boolean; messages?: Message[]; logins?: unknown[] } = {}) {
  app.answer((request) => request["name"] === "list_providers" ? { providers: [provider("other", [login("spare")]), provider("claude", logins)] } : undefined);
  const { toasts } = await import("../../src/browser/ui/toast.tsx");
  const clear = () => { for (const shown of toasts.getSnapshot()) toasts.dismiss(shown.id); };
  clear();
  app.restores.push(clear);
  await history(messages);
  const { Transcript } = await import("../../src/browser/chat/Transcript.tsx");
  const view = await mount(<Transcript character="ada" mobile={false} readOnly={readOnly} />);
  await settle();
  const card = () => view.host.querySelector<HTMLElement>(".notice-card");
  return {
    ...view,
    card,
    says: () => card()?.querySelector("span")?.textContent ?? null,
    offers: () => [...card()?.querySelectorAll(":scope button") ?? []].map((each) => each.textContent),
    generate: () => view.host.querySelector<HTMLButtonElement>(".no-reply button"),
    generates: () => view.host.querySelector(".no-reply button")?.textContent ?? null,
    toasts: () => toasts.getSnapshot().map((shown) => [shown.text, shown.tone]),
  };
}

const asks = (since: number) => app.sent(since).filter((request) => request["type"] === "regen" || request["type"] === "message");

async function fail(since: number, message = "HTTP 429: usage limit reached", code = "provider_error"): Promise<void> {
  const rid = asks(since).at(-1)?.["rid"];
  await acting(async () => { app.socket().receive({ type: "request_finished", rid, outcome: "failed", error: { code, message } }); await Bun.sleep(5); });
}

async function send(values?: Record<string, unknown>): Promise<number> {
  const since = app.socket().sent.length;
  await acting(async () => { void app.state().conversation.submit("message", values ?? { text: "m_ask", stream: true }).catch(() => {}); await Bun.sleep(5); });
  await acting(() => { app.socket().receive({ type: "request_accepted", rid: asks(since)[0]?.["rid"] }); });
  return since;
}

test("a message left without a reply offers one, but not one of the character's own, one being answered or in a thread kept to read", async () => {
  const view = await transcript();
  expect([view.generates(), view.says()]).toEqual(["Generate reply", null]);
  const since = app.socket().sent.length;
  await click(view.generate());
  await settle();
  expect([asks(since).map((request) => request["type"]), view.generates()]).toEqual([["regen"], null]);
  await fail(since, "gone", "not_found");
  expect([view.says(), view.toasts(), view.generates()], "a request that never got to the model leaves the message as it was").toEqual([null, [["gone", "error"]], "Generate reply"]);
  await history([ASKED, said("m_instruction", "system")]);
  expect(view.generates(), "an instruction isn't a reply").toBe("Generate reply");
  await history([ASKED, said("m_reply", "assistant")]);
  expect(view.generates()).toBeNull();
  await history([{ ...ASKED, origin: "autonomous" }]);
  expect(view.generates()).toBeNull();
  await view.unmount();
  expect((await transcript({ readOnly: true })).generates()).toBeNull();
});

test("a reply that failed says why under the message until it is tried again or put away", async () => {
  const view = await transcript();
  await fail(await send());
  await settle();
  expect([view.says(), view.card()?.getAttribute("role"), view.offers(), view.generates(), view.toasts()]).toEqual(["HTTP 429: usage limit reached", "alert", ["Try again", "Dismiss"], null, []]);
  const since = app.socket().sent.length;
  await click(button(view.card() ?? view.host, "Try again"));
  await settle();
  expect([asks(since).map(({ type, stream }) => [type, stream]), view.says()], "the message is already there, so only its reply is asked for").toEqual([[["regen", true]], null]);
  await fail(since, "still at the limit");
  expect([view.says(), view.toasts()]).toEqual(["still at the limit", []]);
  await click(button(view.card() ?? view.host, "Dismiss"));
  expect([view.says(), view.generates()]).toEqual([null, "Generate reply"]);
});

test("trying again asks the way it was asked before: for another take, or to carry on", async () => {
  const view = await transcript({ messages: [ASKED, said("m_reply", "assistant")] });
  const { conversation } = app.state();
  let since = app.socket().sent.length;
  await acting(async () => { void conversation.regenerate({ anotherTake: true, reason: "shorter" }, true).catch(() => {}); await Bun.sleep(5); });
  const [first] = asks(since);
  await fail(since);
  since = app.socket().sent.length;
  await click(button(view.card() ?? view.host, "Try again"));
  await settle();
  const { rid: _first, ...before } = first ?? {};
  const { rid: _again, ...after } = asks(since)[0] ?? {};
  expect([after, after["reason"]]).toEqual([before, "shorter"]);
  await fail(since);
  since = await send({ text: "", stream: true, images: [] });
  await fail(since);
  since = app.socket().sent.length;
  await click(button(view.card() ?? view.host, "Try again"));
  await settle();
  expect(asks(since).map(({ type, text }) => [type, text])).toEqual([["message", ""]]);
  await fail(since);
});

test("a failed reply can be tried again with another login of the model's provider, once that one is in use", async () => {
  const logins = (used: string, next?: string) => ["work", "home", "gone"].map((name) => login(name, {
    in_use: name === used, ...(name === next ? { next: true } : {}), ...(name === "gone" ? { standing: "signed_out" } : {}),
    windows: name === "home" ? [{ window: "five_hour", label: "5-hour", percent_used: 0.123, resets_at: null }, { window: "seven_day", label: "Weekly", percent_used: 0.5, resets_at: null }] : [],
  }));
  const view = await transcript({ logins: logins("work") });
  await fail(await send());
  await settle();
  expect(view.offers()).toEqual(["Try again", "Try again with…", "Dismiss"]);
  let busy = true;
  app.answer((request) => request["name"] === "select_credential" ? { provider: provider("claude", busy ? logins("work", "home") : logins("home")), message: "claude switches to home when replies in progress have finished", file: "" }
    : request["name"] === "list_providers" ? { providers: [provider("claude", logins("work"))] } : undefined);
  const items = () => [...document.body.querySelectorAll<HTMLElement>("[role=menuitem]")];
  const since = app.socket().sent.length;
  const opener = () => button(view.card() ?? view.host, "Try again with…");
  expect(opener().getAttribute("aria-expanded")).toBe("false");
  await click(opener());
  expect(opener().getAttribute("aria-expanded")).toBe("true");
  expect(items().map((item) => [item.querySelector(".menu-label")?.textContent, item.textContent.includes("5h 12% · 7d 50%")]), "not the one in use, one signed out, or another provider's").toEqual([["home", true]]);
  await click(items()[0]);
  await settle(10);
  expect([asks(since), view.toasts()], "while another reply holds the login, trying again would only fail again").toEqual([[], [["claude switches to home when replies in progress have finished", "info"]]]);
  busy = false;
  await click(button(view.card() ?? view.host, "Try again with…"));
  await click(items()[0]);
  await settle(10);
  expect([app.sent(since).filter((request) => request["name"] === "select_credential").map((request) => request["args"]).at(-1), asks(since).map((request) => request["type"])]).toEqual([{ provider: "claude", credential: "home" }, ["regen"]]);
  await fail(since);
});

test("a reply that fails in a thread no longer on screen says which one, and waits there", async () => {
  const view = await transcript();
  const since = await send();
  await history([], "side");
  await fail(since);
  expect([view.says(), view.toasts()]).toEqual([null, [["“story”: HTTP 429: usage limit reached", "error"]]]);
  await history([ASKED]);
  expect(view.says()).toBe("HTTP 429: usage limit reached");
});

test("a reply that fails in a thread with a name is told by its name", async () => {
  const view = await transcript();
  app.answer((request) => request["name"] === "list_threads" ? { ...LISTING, threads: [{ id: "side", created_at: "2026-11-02T00:00:00Z", current: false, label: "The side road" }, { id: "story", created_at: "2026-11-01T00:00:00Z", current: true, label: "The lamp" }] } : undefined);
  await acting(async () => { await app.state().workspace.refreshThreads(); });
  const since = await send();
  await history([], "side");
  await fail(since);
  expect(view.toasts()).toEqual([["“The lamp”: HTTP 429: usage limit reached", "error"]]);
});

test("a reply that fails while another thread is opening says so as well", async () => {
  const view = await transcript();
  app.answer((request) => request["name"] === "switch_thread" ? HOLD : undefined);
  const since = await send();
  await acting(async () => { void app.state().workspace.openThread("side").catch(() => {}); await Bun.sleep(0); });
  expect([app.state().workspace.getSnapshot().thread, app.state().workspace.getSnapshot().opening?.thread]).toEqual(["story", "side"]);
  await fail(since);
  expect(view.toasts()).toEqual([["“story”: HTTP 429: usage limit reached", "error"]]);
});

test("no reply can be asked for while Shore is away or paused", async () => {
  await transcript();
  const { NoReply } = await import("../../src/browser/chat/no_reply.tsx");
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  const halted = { halted: true, since: AT, by: "user" } as never;
  const offered = async (failure: string | undefined, over: Record<string, unknown>) => {
    const view = await mount(<NoReply state={{ ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", halt: null, ...over }} failure={failure} />);
    const shown = [button(view.host, failure === undefined ? "Generate reply" : "Try again").disabled, await iconsIn(view.host)];
    await view.unmount();
    return shown;
  };
  for (const [failure, icons] of [[undefined, ["send 14"]], ["HTTP 429", ["alert 16"]]] as const) {
    expect([await offered(failure, {}), await offered(failure, { status: "reconnecting" }), await offered(failure, { halt: halted })]).toEqual([[false, [...icons]], [true, [...icons]], [true, [...icons]]]);
  }
});
