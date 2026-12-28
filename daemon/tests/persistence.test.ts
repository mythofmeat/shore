import { describe, expect, spyOn, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { ContentBlock, ImageRef, Message } from "../src/engine/types.ts";
import { completedResponseMessages, emitNewMessageEvent, lastRequestWithResponse, persistAndNotify, type PersistContext, type PersistParams, type WireRequest } from "../src/handler/persistence.ts";
import type { UsageBudgetWarningEvent } from "../src/ledger/budget.ts";
import type { PlanCall, PlanLimitWarningEvent } from "../src/ledger/plan_limits.ts";
import type { StreamResult } from "../src/llm/stream.ts";
import { shoreLog } from "../src/log.ts";
import type { NotificationService } from "../src/notifications.ts";
import type { ServerMessage } from "../src/protocol/server.ts";
import { shownPicturePath } from "../src/storage/sent_pictures.ts";
import { CharacterWorkspace } from "../src/tools/character_workspace.ts";
import { transparentPng } from "./support/test_images.ts";
import { testTmp } from "./support/tmp.ts";

const NOW = "2026-12-02T10:00:00.000Z";

class Thread {
  readonly thread = "main";
  readonly kept: Message[] = [];
  readonly replaced: { from?: string; messages: Message[] }[] = [];

  appendMessage(message: Message): Promise<void> {
    this.kept.push(structuredClone(message));
    return Promise.resolve();
  }
  replaceAfterLastUserTurn(messages: Message[]): Promise<number> {
    this.replaced.push({ messages: structuredClone(messages) });
    return Promise.resolve(messages.length);
  }
  replaceFrom(from: string, messages: Message[]): Promise<void> {
    this.replaced.push({ from, messages: structuredClone(messages) });
    return Promise.resolve();
  }
  currentRevision(): number {
    return 7;
  }
}

interface World {
  ctx: PersistContext;
  frames: ServerMessage[];
  events: ServerMessage[];
  notified: unknown[][];
  completed: unknown[][];
  lastRequests: WireRequest[];
}

function world(checks: { usage?: () => Promise<UsageBudgetWarningEvent[]>; plan?: (character: string, call: PlanCall) => Promise<PlanLimitWarningEvent[]> } = {}): World {
  const frames: ServerMessage[] = [];
  const events: ServerMessage[] = [];
  const notified: unknown[][] = [];
  const completed: unknown[][] = [];
  const lastRequests: WireRequest[] = [];
  let ids = 0;
  const ctx: PersistContext = {
    emitEvent: (message) => { events.push(message); },
    sendDirect: (message) => { frames.push(message); },
    autonomy: {
      notifyLastRequest: (_character, request) => { lastRequests.push(request); },
    },
    notifier: {
      notify: (...args: unknown[]) => { notified.push(args); },
      notifyUnread: (...args: unknown[]) => { completed.push(args); },
    } as unknown as NotificationService,
    newlyCrossedUsageBudgetWarnings: checks.usage ?? (async () => []),
    newlyCrossedPlanLimitWarnings: checks.plan ?? (async () => []),
    now: () => NOW,
    newMessageId: () => `m_reply_${String(++ids)}`,
  };
  return { ctx, frames, events, notified, completed, lastRequests };
}

function result(model: string, blocks: ContentBlock[], content = ""): StreamResult {
  return {
    content,
    model,
    finish_reason: "end_turn",
    usage: { input_tokens: 10, output_tokens: 2, cache_read_tokens: 0, cache_creation_tokens: 0 },
    timing: { total_ms: 10, time_to_first_token_ms: 2 },
    tool_uses: [],
    content_blocks: blocks,
  };
}

function params(overrides: Partial<PersistParams> = {}): PersistParams {
  return {
    charName: "ada",
    resolvedProviderKey: "anthropic",
    result: result("claude-answered", [{ type: "text", text: "Here you go." }]),
    request: { model: "claude-asked", messages: [{ role: "user", content: [{ type: "text", text: "Leave me a note" }] }] },
    keepaliveIntervalMs: undefined,
    toolIntermediateMessages: [],
    ...overrides,
  };
}

const call: Message = {
  msg_id: "m_call", role: "assistant", content: "", images: [],
  content_blocks: [{ type: "tool_use", id: "tool_read", name: "read", input: {} }], timestamp: NOW,
};
const answer: Message = {
  msg_id: "m_answer", role: "user", content: "ok", images: [],
  content_blocks: [{ type: "tool_result", tool_use_id: "tool_read", content: "ok" }], timestamp: NOW,
};

const usageWarning = (scope: UsageBudgetWarningEvent["scope"], message: string): UsageBudgetWarningEvent => ({
  budget: "monthly", message, current_cost: 8, cost_limit: 10, percent_used: 80, crossed_warn_at: [0.8],
  period: "month", period_start: "2026-12-01T00:00:00Z", reset_at: "2027-01-01T00:00:00Z", reset_at_display: "Jan 1", scope,
});

const planWarning: PlanLimitWarningEvent = {
  window: "five_hour", limit: "session", message: "The session limit is 90% used", percent_used: 90, crossed_warn_at: [0.9],
  limit_at: 100, over_limit: false, resets_at: "2026-12-02T15:00:00Z", resets_at_display: "3 PM",
};

describe("a reply that is kept", () => {
  test("is stamped with the key and the model that made it, the model asked for when the stream named none, and so are its tool rounds but not what its tools returned", async () => {
    const named = new Thread();
    await persistAndNotify(world().ctx, named, params({ toolIntermediateMessages: [call, answer] }));
    expect(named.kept.map((message) => [message.msg_id, message.provider_key, message.model])).toEqual([
      ["m_call", "anthropic", "claude-answered"],
      ["m_answer", undefined, undefined],
      ["m_reply_1", "anthropic", "claude-answered"],
    ]);
    expect(["provider_key" in (named.kept[1] ?? {}), "model" in (named.kept[1] ?? {})]).toEqual([false, false]);

    const unnamed = new Thread();
    await persistAndNotify(world().ctx, unnamed, params({ toolIntermediateMessages: [call], result: result("", [{ type: "text", text: "Here you go." }]) }));
    expect(unnamed.kept.map((message) => message.model)).toEqual(["claude-asked", "claude-asked"]);

    const blank = new Thread();
    await persistAndNotify(world().ctx, blank, params({ toolIntermediateMessages: [call], request: { model: "", messages: [] }, result: result("", [{ type: "text", text: "Here you go." }]) }));
    expect(blank.kept.map((message) => "model" in message)).toEqual([false, false]);
  });

  test("marks what the model said with the attempt it belongs to, and leaves a note sent only for that attempt out of what keeps the cache warm", async () => {
    const thread = new Thread();
    const { ctx, lastRequests } = world();
    await persistAndNotify(ctx, thread, params({
      toolIntermediateMessages: [call, answer],
      attempt: "at_2",
      request: { model: "claude-asked", messages: [
        { role: "user", content: [{ type: "text", text: "Leave me a note" }] },
        { role: "user", content: [{ type: "text", text: "this is a second try" }], attempt_only: true },
      ] },
    }));
    expect(thread.kept.map((message) => [message.role, message.attempt])).toEqual([["assistant", "at_2"], ["user", undefined], ["assistant", "at_2"]]);
    expect(lastRequests.map((request) => request.messages.map((message) => message.content.map((block) => block.type === "text" ? block.text : block.type)))).toEqual([[["Leave me a note"], ["Here you go."]]]);

    const unmarked = new Thread();
    await persistAndNotify(world().ctx, unmarked, params({ toolIntermediateMessages: [call] }));
    expect(unmarked.kept.map((message) => "attempt" in message)).toEqual([false, false]);
  });

  test("is what the cache is kept warm with and is announced as done, unless a reminder woke the character for it", async () => {
    const told = async (wake: boolean | undefined): Promise<number[]> => {
      const { ctx, lastRequests, completed } = world();
      await persistAndNotify(ctx, new Thread(), params(wake === undefined ? {} : { wake }));
      return [lastRequests.length, completed.length];
    };
    expect([await told(undefined), await told(false), await told(true)]).toEqual([[1, 1], [1, 1], [0, 0]]);
  });

  test("shows the pictures its tool rounds put up, and the event for it carries them too", async () => {
    const shown: ImageRef = { path: "/nowhere/lamp.png", embed: "![[lamp.png]]", name: "lamp.png" };
    const thread = new Thread();
    const { ctx, events } = world();
    await persistAndNotify(ctx, thread, params({ toolIntermediateMessages: [{ ...call, images: [shown] }, answer] }));
    expect(thread.kept.at(-1)?.images).toEqual([shown]);
    expect(events.flatMap((event) => event.type === "new_message" ? [[event.msg_id, event.images]] : [])).toEqual([["m_reply_1", [shown]]]);
  });

  test("asked for again replaces the reply to the user's message, one with rounds already kept replaces only those, and each is announced at the revision it made", async () => {
    const replacing = async (over: Partial<PersistParams>) => {
      const thread = new Thread();
      const { ctx, events } = world();
      await persistAndNotify(ctx, thread, params(over));
      expect(thread.kept).toEqual([]);
      expect(events.flatMap((event) => event.type === "new_message" ? [[event.msg_id, event.revision, event.origin]] : [])).toEqual([["m_reply_1", 7, "assistant_reply"]]);
      return thread.replaced.map(({ from, messages }) => [from, messages.map((message) => message.msg_id)]);
    };
    expect(await replacing({ regenAlt: { alternatives: [] } })).toEqual([[undefined, ["m_reply_1"]]]);
    expect(await replacing({ keptFrom: "m_round" })).toEqual([["m_round", ["m_reply_1"]]]);
    expect(await replacing({ regenAlt: { alternatives: [] }, keptFrom: "m_round" })).toEqual([[undefined, ["m_reply_1"]]]);
  });

  test("whose last round holds what a tool returned shows that too in the event, and the notification has only what the character said", async () => {
    const { ctx, events, completed } = world();
    await persistAndNotify(ctx, new Thread(), params({
      result: result("claude-answered", [{ type: "text", text: "Here you go." }, { type: "tool_result", tool_use_id: "tool_read", content: "the file says hi" }]),
    }));
    expect(events.flatMap((event) => event.type === "new_message" ? [event.content] : [])).toEqual(["Here you go.\nthe file says hi"]);
    expect(completed).toEqual([[["message_complete"], { character: "ada", thread: "main", body: "Here you go." }]]);
  });

  test("is notified of by what the character said last, before a tool call when it said nothing after", async () => {
    const speaking: Message = { ...call, content_blocks: [{ type: "text", text: "Let me look." }, ...call.content_blocks] };
    const body = async (last: ContentBlock[]) => {
      const { ctx, completed } = world();
      await persistAndNotify(ctx, new Thread(), params({ toolIntermediateMessages: [speaking, answer], result: result("claude-answered", last) }));
      return completed.map((args) => (args[1] as { body: string }).body);
    };
    expect(await body([{ type: "text", text: "It says hi." }])).toEqual(["It says hi."]);
    expect(await body([{ type: "text", text: "  " }])).toEqual(["Let me look."]);
  });

  test("that came back empty keeps nothing and has no words to notify with", async () => {
    expect(completedResponseMessages(result("claude-answered", []))).toEqual([]);
    const thread = new Thread();
    const { ctx, completed } = world();
    await persistAndNotify(ctx, thread, params({ result: result("claude-answered", []) }));
    expect(thread.kept).toEqual([]);
    expect(completed.map((args) => args[1])).toEqual([{ character: "ada", thread: "main", body: "" }]);
  });

  test("that was cut off before it said anything is kept for the call it was writing, which isn't kept for the cache", async () => {
    const cut_off = [{ name: "bash", input: { command: "ec" } }];
    const cut = { ...result("claude-answered", []), cut_off };
    const thread = new Thread();
    const { ctx } = world();
    await persistAndNotify(ctx, thread, params({ result: cut }));
    expect(thread.kept).toMatchObject([{ role: "assistant", content: "", content_blocks: [], cut_off }]);
    const request: WireRequest = { model: "claude-asked", messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] };
    expect(lastRequestWithResponse(request, completedResponseMessages(cut)).messages).toEqual(request.messages);
    const spoken = completedResponseMessages({ ...result("claude-answered", [{ type: "text", text: "Now." }]), cut_off });
    expect(JSON.stringify(lastRequestWithResponse(request, spoken))).not.toContain("cut_off");
  });

  test("sends the pictures it names, says which in the notification, and sends none for what a tool round's results say", async () => {
    const root = testTmp(`persistence-${crypto.randomUUID()}`);
    const dir = join(root, "workspace");
    const sent = join(root, "sent");
    await mkdir(dir, { recursive: true });
    await mkdir(sent, { recursive: true });
    await writeFile(join(dir, "lamp.png"), transparentPng(8, 8));
    const thread = new Thread();
    const { ctx, completed } = world();
    const results: Message = { ...answer, content_blocks: [...answer.content_blocks, { type: "text", text: "the tool drew ![[lamp.png]]" }] };
    await persistAndNotify(ctx, thread, params({
      toolIntermediateMessages: [call, results],
      result: result("claude-answered", [{ type: "text", text: "The lamp: ![[lamp.png]]" }]),
      pictures: { workspace: new CharacterWorkspace(dir), dir: sent },
    }));
    expect(thread.kept.map((message) => message.images.map((image) => image.name))).toEqual([[], [], ["lamp.png"]]);
    const lamp = thread.kept.at(-1)?.images[0]?.path ?? "";
    expect(lamp).toStartWith(sent);
    expect(completed.map((args) => args[1])).toEqual([{ character: "ada", thread: "main", body: "The lamp: [picture: lamp.png]", picture: shownPicturePath(lamp) }]);
  });
});

describe("after a reply is kept", () => {
  test("each usage budget it crossed is sent to the one who asked and shown as a notification, its scope left out when it is the budget itself", async () => {
    const { ctx, frames, notified } = world({ usage: async () => [usageWarning("budget", "80% of the monthly budget"), usageWarning("pace", "spending faster than the month allows")] });
    await persistAndNotify(ctx, new Thread(), params({ request: { model: "claude-asked", messages: [], rid: "r-1" } }));
    expect(frames.flatMap((frame) => frame.type === "usage_warning" ? [[frame.rid, frame.scope, frame.message, frame.budget]] : [])).toEqual([
      ["r-1", null, "80% of the monthly budget", "monthly"],
      ["r-1", "pace", "spending faster than the month allows", "monthly"],
    ]);
    expect(notified).toEqual([
      ["ada", "usage_warning", "Shore usage warning", "80% of the monthly budget"],
      ["ada", "usage_warning", "Shore usage warning", "spending faster than the month allows"],
    ]);
  });

  test("a Claude plan limit it crossed is told the same way, and only for a reply made on the plan", async () => {
    const asked: [string, PlanCall][] = [];
    const plan = async (character: string, planned: PlanCall): Promise<PlanLimitWarningEvent[]> => {
      asked.push([character, planned]);
      return [planWarning];
    };
    const off = world({ plan });
    await persistAndNotify(off.ctx, new Thread(), params({ plan: undefined }));
    await persistAndNotify(off.ctx, new Thread(), params());
    expect([asked, off.frames, off.notified]).toEqual([[], [], []]);

    const on = world({ plan });
    await persistAndNotify(on.ctx, new Thread(), params({ plan: { sdk: "claude_agent", model: "opus" } }));
    expect(asked).toEqual([["ada", { sdk: "claude_agent", model: "opus" }]]);
    expect(on.frames).toEqual([{ type: "plan_limit_warning", rid: null, ...planWarning }]);
    expect(on.notified).toEqual([["ada", "usage_warning", "Shore usage warning", "The session limit is 90% used"]]);
  });

  test("a reply on Claude's plan isn't done until its plan limit warnings are told", async () => {
    let land = (_warnings: PlanLimitWarningEvent[]): void => {};
    const { ctx, frames } = world({ plan: () => new Promise((resolve) => { land = resolve; }) });
    let done = false;
    const persisted = persistAndNotify(ctx, new Thread(), params({ plan: { sdk: "claude_agent", model: "opus" } })).then(() => { done = true; });
    await new Promise((resolve) => { setImmediate(resolve); });
    expect([done, frames]).toEqual([false, []]);
    land([planWarning]);
    await persisted;
    expect(frames).toEqual([{ type: "plan_limit_warning", rid: null, ...planWarning }]);
  });

  test("an agy plan limit it crossed is told once agy's slow reading of its limits lands, without holding the reply up", async () => {
    let land = (_warnings: PlanLimitWarningEvent[]): void => {};
    const asked: PlanCall[] = [];
    const { ctx, frames, notified } = world({
      plan: (_character, planned) => {
        asked.push(planned);
        return new Promise((resolve) => { land = resolve; });
      },
    });
    await persistAndNotify(ctx, new Thread(), params({ plan: { sdk: "agy", model: "gemini-4-carbon" } }));
    expect([asked, frames, notified]).toEqual([[{ sdk: "agy", model: "gemini-4-carbon" }], [], []]);
    land([planWarning]);
    await Promise.resolve();
    await Promise.resolve();
    expect(frames).toEqual([{ type: "plan_limit_warning", rid: null, ...planWarning }]);
    expect(notified).toEqual([["ada", "usage_warning", "Shore usage warning", "The session limit is 90% used"]]);
  });

  test("a check for crossed limits that fails is logged and the reply still lands", async () => {
    const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
    try {
      const { ctx, frames } = world({ usage: async () => { throw new Error("ledger locked"); }, plan: async () => { throw new Error("plan unknown"); } });
      const thread = new Thread();
      await persistAndNotify(ctx, thread, params({ plan: { sdk: "claude_agent", model: "opus" } }));
      expect(thread.kept.map((message) => message.msg_id)).toEqual(["m_reply_1"]);
      expect(frames).toEqual([]);
      expect(warned.mock.calls.map(([line]) => String(line))).toEqual([
        "shore: usage budget warning check failed: Error: ledger locked",
        "shore: plan limit warning check failed: Error: plan unknown",
      ]);
    } finally {
      warned.mockRestore();
    }
  });

  test("what is kept for keeping the cache warm ends with the reply, sent to the key the request went to", () => {
    const request: WireRequest = { model: "claude-asked", provider_key: "anthropic", messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] };
    const reply = completedResponseMessages(result("claude-answered", [{ type: "text", text: "hello" }]));
    expect(lastRequestWithResponse(request, reply).messages.at(-1)).toStrictEqual({ role: "assistant", content: [{ type: "text", text: "hello" }], model: "claude-asked", provider_key: "anthropic" });
    const { provider_key: _key, ...keyless } = request;
    expect(lastRequestWithResponse(keyless, reply).messages.at(-1)).toStrictEqual({ role: "assistant", content: [{ type: "text", text: "hello" }], model: "claude-asked" });
    expect(request.messages).toHaveLength(1);
  });
});

describe("a new message event", () => {
  test("carries the request id when there is one, and the bytes of each picture it shows", async () => {
    const root = testTmp(`persistence-${crypto.randomUUID()}`);
    await mkdir(root, { recursive: true });
    const picture = join(root, "lamp.png");
    await writeFile(picture, transparentPng(4, 4));
    const message: Message = { msg_id: "m_user", role: "user", content: "look", images: [{ path: picture }], content_blocks: [{ type: "text", text: "look" }], timestamp: NOW };
    const events: ServerMessage[] = [];
    emitNewMessageEvent((event) => { events.push(event); }, "ada", "user_input", 3, structuredClone(message), "story", "r-9");
    emitNewMessageEvent((event) => { events.push(event); }, "ada", "user_input", 4, structuredClone(message));
    expect(events.map((event) => event.type === "new_message" ? [event.thread, event.rid, "rid" in event, event.images[0]?.data] : [])).toEqual([
      ["story", "r-9", true, transparentPng(4, 4).toString("base64")],
      ["main", undefined, false, transparentPng(4, 4).toString("base64")],
    ]);
  });
});
