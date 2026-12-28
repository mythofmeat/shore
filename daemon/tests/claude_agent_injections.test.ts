import { expect, setSystemTime, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { shoreLog } from "../src/log.ts";
import {
  anchorKeys,
  contextFilterEnvironment,
  filterInjectedContext,
  insertSystemNotes,
  reportRemovedContext,
  RESUME_PROMPT,
  takesSystemMessages,
  type RemovedContext,
  type SystemNote,
} from "../src/llm/providers/claude_agent_injections.ts";
import { installWireCapture, newWireScope, withWireScope, type WireExchange } from "../src/llm/wire_capture.ts";
import { required } from "../src/util/required.ts";
import { until } from "./support/until.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const NATIVE = "claude-opus-5";
const OLDER = "claude-haiku-4-5";

type Seen = { method: string; path: string; host: string | null; body: string };

function textKey(words: string): string {
  return `text:${createHash("sha256").update(words).digest("hex").slice(0, 32)}`;
}

function unique(): string {
  return crypto.randomUUID().replace(/\d/g, digit => "ghijklmnop".charAt(Number(digit)));
}

function user(content: unknown): Record<string, unknown> {
  return { role: "user", content };
}

function said(words: string): Record<string, unknown> {
  return { role: "assistant", content: [{ type: "text", text: words }] };
}

function text(value: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { type: "text", text: value, ...extra };
}

function noteOn(message: Record<string, unknown>, note: string): SystemNote {
  return { anchor: required(anchorKeys([message])[0]?.[0]), text: note };
}

async function startUpstream(): Promise<{ url: string; host: string; seen: Seen[]; stop: () => Promise<void> }> {
  const seen: Seen[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      seen.push({ method: request.method, path: `${url.pathname}${url.search}`, host: request.headers.get("host"), body: await request.text() });
      if (url.pathname === "/gzipped") {
        return new Response(Bun.gzipSync(new TextEncoder().encode(JSON.stringify({ reply: "unpacked once" }))), {
          headers: { "content-type": "application/json", "content-encoding": "gzip" },
        });
      }
      return Response.json({ ok: true }, { status: 201 });
    },
  });
  return { url: `http://127.0.0.1:${String(server.port)}`, host: `127.0.0.1:${String(server.port)}`, seen, stop: () => server.stop(true) };
}

function postJson(base: string, path: string, body: string, method = "POST"): Promise<Response> {
  return fetch(`${base}${path}`, { method, headers: { "content-type": "application/json" }, body });
}

test("a user turn's anchor names its tool results, or else its last words, counting repeats, and other turns have none", () => {
  expect(anchorKeys([
    user("  hello  "),
    { role: "assistant", content: "hello" },
    user([text("hello"), text("   ")]),
    user([{ type: "tool_result", tool_use_id: "toolu_1" }, { type: "tool_result", tool_use_id: 7 }, text("beside")]),
    user([{ type: "tool_result", tool_use_id: 7 }, text("after")]),
    user([{ type: "image", source: {} }]),
    user([]),
    user(null),
    user([{ type: "tool_result", tool_use_id: "toolu_2" }, { type: "tool_result", tool_use_id: "toolu_3" }]),
  ])).toStrictEqual([
    [`${textKey("hello")}#0`],
    [],
    [`${textKey("hello")}#1`],
    ["result:toolu_1"],
    [`${textKey("after")}#0`],
    [],
    [],
    [],
    ["result:toolu_2", "result:toolu_3"],
  ]);
});

test("system messages go to the newest Opus, Fable, Mythos and Sonnet models under any date or long-context suffix, and to nothing else", () => {
  for (const model of ["claude-opus-5-6", "claude-opus-5-5", "claude-opus-5", "claude-opus-4-8", "claude-fable-5-2", "claude-fable-5-1", "claude-fable-5",
    "claude-mythos-5-2", "claude-mythos-5-1", "claude-mythos-5", "claude-sonnet-5-6", "claude-sonnet-5-5", "claude-opus-5[1m]", "claude-sonnet-5-5-20261001",
    "claude-opus-5-20261001[1m]"]) {
    expect(takesSystemMessages(model), model).toBe(true);
  }
  for (const model of ["claude-opus-4-1", "claude-sonnet-4-5", "opus", "claude-opus-5-1m", "", 5, undefined, null]) {
    expect(takesSystemMessages(model), String(model)).toBe(false);
  }
});

test("on a model that reads system messages, a note follows the turn it belongs to as its own system message, or joins the one already there", () => {
  const first = user("first");
  const second = user([text("second")]);
  const third = user([text("third")]);
  const notes = [noteOn(first, "NOTE ONE"), noteOn(first, "NOTE TWO"), noteOn(third, "NOTE THREE")];
  const out = insertSystemNotes({ model: NATIVE, max_tokens: 9, messages: [first, said("ok"), second, said("fine"), third] }, notes);
  expect(out).toStrictEqual({
    model: NATIVE,
    max_tokens: 9,
    messages: [
      first,
      { role: "system", content: [text("NOTE ONE"), text("NOTE TWO")] },
      said("ok"),
      second,
      said("fine"),
      third,
      { role: "system", content: [text("NOTE THREE")] },
    ],
  });
  expect(notes.map(note => note.delivered === true)).toEqual([true, true, true]);

  const control = { role: "system", content: [{ type: "tool_addition", tool: { name: "look" } }], output_config: { effort: "high" } };
  const merged = insertSystemNotes({ model: `${NATIVE}[1m]`, messages: [first, control, said("ok")] }, [noteOn(first, "NOTE ONE")]);
  expect(merged).toStrictEqual({
    model: `${NATIVE}[1m]`,
    messages: [
      first,
      { ...control, content: [text("NOTE ONE"), { type: "tool_addition", tool: { name: "look" } }] },
      said("ok"),
    ],
  });
  const asString = insertSystemNotes({ model: NATIVE, messages: [first, { role: "system", content: "already here" }, said("ok")] }, [noteOn(first, "NOTE ONE")]);
  expect(asString.messages).toStrictEqual([first, { role: "system", content: [text("NOTE ONE"), text("already here")] }, said("ok")]);
});

test("on an older model, a note is added to the end of the turn it belongs to", () => {
  const first = user("first");
  const second = user([text("second"), { type: "image", source: {} }]);
  const notes = [noteOn(first, "NOTE ONE"), noteOn(second, "NOTE TWO")];
  expect(insertSystemNotes({ model: OLDER, messages: [first, said("ok"), second] }, notes)).toStrictEqual({
    model: OLDER,
    messages: [
      user([text("first"), text("NOTE ONE")]),
      said("ok"),
      user([text("second"), { type: "image", source: {} }, text("NOTE TWO")]),
    ],
  });
  expect(notes.map(note => note.delivered)).toEqual([true, true]);
});

test("a model Shore doesn't know reads a note as a system message once the CLI has sent it one of its own", () => {
  const first = user("first");
  const control = { role: "system", content: [], output_config: { effort: "high" } };
  expect(insertSystemNotes({ model: "claude-opus-9", messages: [first, control, said("ok")] }, [noteOn(first, "NOTE ONE")]).messages)
    .toStrictEqual([first, { ...control, content: [text("NOTE ONE")] }, said("ok")]);
  expect(insertSystemNotes({ model: "claude-opus-9", messages: [first, said("ok")] }, [noteOn(first, "NOTE ONE")]).messages)
    .toStrictEqual([user([text("first"), text("NOTE ONE")]), said("ok")]);
});

test("a note waits while its turn is followed by another user turn, and a request with no notes or no messages is left as it was", () => {
  const first = user([text("first")]);
  const second = user([text("second")]);
  const waiting = noteOn(first, "WAITING");
  const due = noteOn(second, "DUE");
  const body = { model: NATIVE, messages: [first, { role: "system", content: [] }, second, said("ok")] };
  expect(insertSystemNotes(body, [waiting, due]).messages).toStrictEqual([
    first, { role: "system", content: [] }, second, { role: "system", content: [text("DUE")] }, said("ok"),
  ]);
  expect(waiting.delivered).toBeUndefined();
  expect(due.delivered).toBe(true);

  const untouched = { model: NATIVE, messages: [first, said("ok")] };
  expect(insertSystemNotes(untouched, [])).toBe(untouched);
  const bare = { model: NATIVE, prompt: "hello" };
  expect(insertSystemNotes(bare, [waiting])).toStrictEqual({ model: NATIVE, prompt: "hello" });
  const spoken = user("spoken");
  expect(insertSystemNotes({ model: OLDER, messages: [spoken, said("ok"), second] }, [{ anchor: "result:toolu_none", text: "NOWHERE" }]).messages)
    .toStrictEqual([spoken, said("ok"), second]);
});

test("the context filter drops injected blocks, reports each with where it sat, keeps their cache breakpoint on the block before, and keeps the CLI's effort and tool controls", () => {
  const ttl = { type: "ephemeral", ttl: "1h" };
  const body = {
    model: "claude-opus-5",
    system: [
      { type: "text", text: "x-anthropic-billing-header: cc_version=1; cc_entrypoint=sdk-ts; cch=00000;" },
      { type: "text", text: "You are a Claude agent, built on Anthropic's Claude Agent SDK.", cache_control: ttl },
      { type: "text", text: "You are Heidi.", cache_control: ttl },
    ],
    messages: [
      { role: "user", content: [
        { type: "text", text: "<system-reminder>\nThe user's email address is x.\n</system-reminder>\n" },
        { type: "text", text: "hello" },
      ] },
      { role: "assistant", content: [{ type: "thinking", thinking: "hm", signature: "s" }, { type: "text", text: "hi" }] },
      { role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "AA==" } },
        { type: "text", text: "[Image: source: /tmp/claude/images/1.png]", cache_control: ttl }] },
      { role: "user", content: "<system-reminder>context</system-reminder>" },
      { role: "assistant", content: [{ type: "text", text: "No response requested." }] },
      { role: "user", content: [{ type: "text", text: "[Request interrupted by user for tool use]" }] },
      { role: "user", content: [{ type: "text", text: "continue" }] },
      { role: "system", content: [{ type: "text", text: "# Environment", cache_control: ttl }], output_config: { effort: "high" } },
      { role: "assistant", content: [{ type: "text", text: "sure" }] },
      { role: "system", content: [{ type: "text", text: "<system-reminder>later</system-reminder>" },
        { type: "tool_addition", tool: { type: "tool_definition", definition: { name: "look" } } }] },
      { role: "system", content: "<system-reminder>folded</system-reminder>", clear_at: "next_user_message" },
    ],
  };
  const filtered = filterInjectedContext(body);
  expect(filtered.body).toEqual({
    model: "claude-opus-5",
    system: [
      { type: "text", text: "You are a Claude agent, built on Anthropic's Claude Agent SDK.", cache_control: ttl },
      { type: "text", text: "You are Heidi.", cache_control: ttl },
    ],
    messages: [
      { role: "user", content: [{ type: "text", text: "hello" }] },
      { role: "assistant", content: [{ type: "thinking", thinking: "hm", signature: "s" }, { type: "text", text: "hi" }] },
      { role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "AA==" }, cache_control: ttl }] },
      { role: "user", content: [{ type: "text", text: "continue", cache_control: ttl }] },
      { role: "system", content: [], output_config: { effort: "high" } },
      { role: "assistant", content: [{ type: "text", text: "sure" }] },
      { role: "system", content: [{ type: "tool_addition", tool: { type: "tool_definition", definition: { name: "look" } } }] },
    ],
  });
  expect(filtered.removed).toEqual([
    { at: "system[0]", after: "the start", kind: "billing header", text: "x-anthropic-billing-header: cc_version=1; cc_entrypoint=sdk-ts; cch=00000;" },
    { at: "messages[0].content[0]", after: "the start", kind: "system reminder", text: "<system-reminder>\nThe user's email address is x.\n</system-reminder>\n" },
    { at: "messages[2].content[1]", after: "user image", kind: "image source note", text: "[Image: source: /tmp/claude/images/1.png]" },
    { at: "messages[3]", after: "user text", kind: "system reminder", text: "<system-reminder>context</system-reminder>" },
    { at: "messages[4].content[0]", after: "user text", kind: "placeholder reply", text: "No response requested." },
    { at: "messages[5].content[0]", after: "assistant text", kind: "interruption note", text: "[Request interrupted by user for tool use]" },
    { at: "messages[7].content[0]", after: "user text", kind: "system message", text: "# Environment" },
    { at: "messages[9].content[0]", after: "assistant text", kind: "system message", text: "<system-reminder>later</system-reminder>" },
    { at: "messages[10]", after: "system tool_addition", kind: "system message", text: "<system-reminder>folded</system-reminder>" },
  ]);
});

test("the filter tells injected context from the conversation by role, shape and exact wording", () => {
  const nudge = "Your tool call was malformed and could not be parsed. Please retry.";
  const filtered = filterInjectedContext({
    system: [text("x-anthropic-billing-header: cc_version=1"), text("you are ada")],
    messages: [
      user([text("hello")]),
      { role: "assistant", content: [{ type: "thinking", thinking: "t", signature: "s" }] },
      user([text("<system-reminder>be brief</system-reminder>", { cache_control: { type: "ephemeral" } })]),
      user([text(RESUME_PROMPT), text(nudge)]),
      { role: "tool", content: [text("<system-reminder>not ours to judge</system-reminder>")] },
      user([text(5)]),
      user("plain words"),
      { role: "assistant", content: "<system-reminder>quoted by the model</system-reminder>" },
      user("<system-reminder>injected as a string</system-reminder>"),
      user(null),
    ],
  });
  expect(filtered.body).toStrictEqual({
    system: [text("you are ada")],
    messages: [
      user([text("hello", { cache_control: { type: "ephemeral" } })]),
      { role: "assistant", content: [{ type: "thinking", thinking: "t", signature: "s" }] },
      { role: "tool", content: [text("<system-reminder>not ours to judge</system-reminder>")] },
      user([text(5)]),
      user("plain words"),
      { role: "assistant", content: "<system-reminder>quoted by the model</system-reminder>" },
      user(null),
    ],
  });
  expect(filtered.removed.map((item) => item.kind)).toEqual(["billing header", "system reminder", "resume prompt", "retry nudge", "system reminder"]);
  expect(filterInjectedContext({ system: [text("x-anthropic-billing-header: cc_version=1")] })).toStrictEqual({ body: { system: [] }, removed: [{ at: "system[0]", after: "the start", kind: "billing header", text: "x-anthropic-billing-header: cc_version=1" }] });
});

test("every note the CLI adds after a failed, cut off or stopped reply is taken out", () => {
  const stopped = "Your response above was stopped by a safety classifier — this is not a tool or API error. " +
    "The rest of it was withheld, and tool calls in it that had not finished did not run. Do not produce that content again, even reworded.";
  const nudges = [
    "The previous response failed to produce a valid tool call. Please retry the tool call now.",
    "Your tool call was malformed and could not be parsed. Please retry.",
    "[Your previous response had no visible output. Please continue and produce a user-visible response.]",
    "The PermissionDenied hook indicated you may retry this tool call.",
    stopped,
    `${stopped} Exception: a tool call whose result reads "Interrupted" was already running when the response was stopped; it may have partially or fully completed.`,
    "Output token limit hit. Resume directly — no apology, no recap of what you were doing. Pick up mid-thought if that is where the cut happened. Break remaining work into smaller pieces.",
    "Your response above was cut off mid-stream. Resume directly from where it stops — no apology, no recap. If none of it survived, answer the request from the start.",
    "Your response above was cut off mid-stream and only your next message is delivered. Write the complete response again from the start — no apology, no mention of the cut-off.",
  ];
  const filtered = filterInjectedContext({ messages: [user([text("hello"), ...nudges.map(nudge => text(nudge))])] });
  expect(filtered.body).toStrictEqual({ messages: [user([text("hello")])] });
  expect(filtered.removed.map(item => [item.kind, item.text])).toEqual(nudges.map(nudge => ["retry nudge", nudge]));
});

test("a cache breakpoint on a removed block with nothing kept before it is dropped, and one on a removed block without a breakpoint adds none", () => {
  const breakpoint = { type: "ephemeral" };
  const filtered = filterInjectedContext({
    messages: [
      user([{ ...text("<system-reminder>first</system-reminder>"), cache_control: breakpoint }, text("hello")]),
      said("hi"),
      user([text("again"), text("<system-reminder>later</system-reminder>")]),
    ],
  });
  expect(filtered.body).toStrictEqual({ messages: [user([text("hello")]), said("hi"), user([text("again")])] });
});

test("what the filter took out is recorded on the call's wire log, counted and named by kind, and nothing is recorded when it took nothing", () => {
  const notes: WireExchange[] = [];
  const uninstall = installWireCapture(note => notes.push(note));
  const target = new URL("https://upstream.example/v1/messages");
  const billing: RemovedContext = { at: "system[0]", after: "the start", kind: "billing header", text: "x-anthropic-billing-header: a" };
  const nudge: RemovedContext = { at: "messages[2].content[1]", after: "user text", kind: "retry nudge", text: "Please retry." };
  const busy: RemovedContext = { at: "messages[3]", after: "user text", kind: "system message", text: `Machine ${unique()} is busy` };
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    withWireScope(newWireScope("call-1", { character: "ada", call_type: "message" }), () => {
      reportRemovedContext(target, []);
      reportRemovedContext(target, [billing]);
      reportRemovedContext(target, [billing, nudge, nudge]);
      expect(warned).not.toHaveBeenCalled();
      reportRemovedContext(target, [busy]);
    });
    expect(warned.mock.calls.map(call => String(call[0])), "a warning says which command shows it").toEqual([
      `claude_agent: removed a system message the CLI added after user text (messages[3]); \`shore trace calls <ID> --wire\` shows it in full: ${JSON.stringify(busy.text)}`,
    ]);
  } finally {
    uninstall();
    warned.mockRestore();
  }
  expect(notes.map(note => [note.call_id, note.method, note.url, note.status_text])).toEqual([
    ["call-1", "FILTER", target.href, "removed 1 part the CLI added (billing header)"],
    ["call-1", "FILTER", target.href, "removed 3 parts the CLI added (billing header, retry nudge)"],
    ["call-1", "FILTER", target.href, "removed 1 part the CLI added (system message)"],
  ]);
  expect(JSON.parse(new TextDecoder().decode(required(notes[0]?.request_body)))).toEqual({ removed: [billing] });
});

test("a system reminder or message the CLI added is warned about once per wording, numbers aside, unless it is empty or the CLI's routine context", () => {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  const target = new URL("https://upstream.example/v1/messages");
  const item = (kind: string, wording: string): RemovedContext => ({ at: "messages[3]", after: "user text", kind, text: wording });
  const tag = unique();
  try {
    reportRemovedContext(target, [
      item("system reminder", `<system-reminder>Check ${tag} on port 8080</system-reminder>`),
      item("system reminder", `<system-reminder>Check ${tag} on port 99</system-reminder>`),
      item("system message", `  Machine ${tag} is busy  `),
      item("system message", `Machine ${tag} is busy`),
      item("retry nudge", `Retry ${tag}`),
      item("billing header", `x-anthropic-billing-header: ${tag}`),
      item("system message", "   "),
      item("system reminder", `<system-reminder>\nAs you answer the user's questions, you can use the following context: ${tag}`),
      item("system message", `# Environment ${tag}`),
    ]);
    expect(warned.mock.calls.map(call => String(call[0]))).toEqual([
      `claude_agent: removed a system reminder the CLI added after user text (messages[3]): ${JSON.stringify(`<system-reminder>Check ${tag} on port 8080</system-reminder>`)}`,
      `claude_agent: removed a system message the CLI added after user text (messages[3]): ${JSON.stringify(`Machine ${tag} is busy`)}`,
    ]);
  } finally {
    warned.mockRestore();
  }
});

test("a warning shows a removed block's words on one line, cut after 300 characters", () => {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  const tag = unique();
  const exact = `${tag}\n\n${"a".repeat(300 - tag.length - 1)}`;
  const over = `${tag}${"b".repeat(301 - tag.length)}`;
  try {
    reportRemovedContext(new URL("https://upstream.example/v1/messages"), [
      { at: "messages[1]", after: "user text", kind: "system message", text: exact },
      { at: "messages[2]", after: "user text", kind: "system message", text: over },
    ]);
    const shown = warned.mock.calls.map(call => JSON.parse(String(call[0]).replace(/^[^:]*:[^:]*: /, "")) as string);
    expect(shown).toEqual([`${tag} ${"a".repeat(300 - tag.length - 1)}`, `${over.slice(0, 300)}…`]);
    expect(required(shown[0]).length).toBe(300);
  } finally {
    warned.mockRestore();
  }
});

test("once 500 wordings have been warned about the list starts over, so an old wording is warned about again", () => {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  const target = new URL("https://upstream.example/v1/messages");
  const wording = (n: number) => `<system-reminder>wording ${n.toString(26).replace(/\d/g, d => String.fromCharCode(113 + Number(d)))}</system-reminder>`;
  const old = `<system-reminder>the old wording ${unique()}</system-reminder>`;
  const warn = (words: string): boolean => {
    const before = warned.mock.calls.length;
    reportRemovedContext(target, [{ at: "messages[0]", after: "the start", kind: "system reminder", text: words }]);
    return warned.mock.calls.length > before;
  };
  const startedOver: number[] = [];
  try {
    expect(warn(old)).toBe(true);
    expect(warn(old)).toBe(false);
    for (let n = 0; n < 1100 && startedOver.length < 2; n += 1) {
      expect(warn(wording(n))).toBe(true);
      if (warn(old)) startedOver.push(n);
    }
  } finally {
    warned.mockRestore();
  }
  expect(startedOver).toHaveLength(2);
  expect(required(startedOver[1]) - required(startedOver[0])).toBe(499);
});

test("the filter passes a call to its upstream as if made there, filtering only posted messages and token counts", async () => {
  const upstream = await startUpstream();
  try {
    const base = required(contextFilterEnvironment(upstream.url).ANTHROPIC_BASE_URL);
    const injected = JSON.stringify({ model: OLDER, messages: [user([text("<system-reminder>x</system-reminder>"), text("hi")])] });
    const cleaned = JSON.stringify({ model: OLDER, messages: [user([text("hi")])] });
    const spaced = injected.replace("{", "{ ");

    const posted = await postJson(base, "/v1/messages?beta=true", injected);
    expect([posted.status, await posted.json()]).toEqual([201, { ok: true }]);
    await postJson(base, "/v1/messages/count_tokens", injected);
    await postJson(base, "/v1/messages/batches", spaced);
    await postJson(base, "/v1/messages", spaced, "PUT");
    const got = await fetch(`${base}/v1/models`);
    expect(got.status).toBe(201);

    expect(upstream.seen).toEqual([
      { method: "POST", path: "/v1/messages?beta=true", host: upstream.host, body: cleaned },
      { method: "POST", path: "/v1/messages/count_tokens", host: upstream.host, body: cleaned },
      { method: "POST", path: "/v1/messages/batches", host: upstream.host, body: spaced },
      { method: "PUT", path: "/v1/messages", host: upstream.host, body: spaced },
      { method: "GET", path: "/v1/models", host: upstream.host, body: "" },
    ]);
  } finally {
    await upstream.stop();
  }
});

test("a posted body that is not a JSON object passes through as it was sent", async () => {
  const upstream = await startUpstream();
  try {
    const base = required(contextFilterEnvironment(`${upstream.url}/`).ANTHROPIC_BASE_URL);
    for (const body of ["not json {", "null", "[1, 2]", "\"words\"", "7"]) {
      const response = await postJson(base, "/v1/messages", body);
      expect(response.status, body).toBe(201);
    }
    expect(upstream.seen.map(seen => seen.body)).toEqual(["not json {", "null", "[1, 2]", "\"words\"", "7"]);
  } finally {
    await upstream.stop();
  }
});

test("a compressed reply reaches the CLI unpacked once", async () => {
  const upstream = await startUpstream();
  try {
    const base = required(contextFilterEnvironment(upstream.url).ANTHROPIC_BASE_URL);
    const response = await fetch(`${base}/gzipped`);
    expect(await response.json()).toEqual({ reply: "unpacked once" });
    expect(response.headers.get("content-encoding")).toBeNull();
  } finally {
    await upstream.stop();
  }
});

test("a path the filter never handed out is not found, and an upstream it cannot reach answers 502 naming it", async () => {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  const closed = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const gone = `http://127.0.0.1:${String(closed.port)}`;
  await closed.stop(true);
  try {
    const base = required(contextFilterEnvironment(gone).ANTHROPIC_BASE_URL);
    const origin = new URL(base).origin;
    const unknown = await fetch(`${origin}/not-a-key/v1/messages`);
    expect(unknown.status).toBe(404);
    const response = await postJson(base, "/v1/messages", JSON.stringify({ messages: [] }));
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ type: "error", error: { type: "api_error", message: `Shore could not reach ${gone}` } });
    expect(warned).toHaveBeenCalledTimes(1);
    expect(String(warned.mock.calls[0]?.[0])).toStartWith(`claude_agent: context filter could not reach ${gone}: `);
  } finally {
    warned.mockRestore();
  }
});

test("a call the CLI gives up on is dropped quietly, not reported as an upstream it could not reach", async () => {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  let arrived = () => {};
  const arrival = new Promise<void>(resolve => {
    arrived = resolve;
  });
  let abandoned = () => {};
  const abandonment = new Promise<void>(resolve => {
    abandoned = resolve;
  });
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      if (new URL(request.url).pathname !== "/v1/models") return new Response("still here");
      request.signal.addEventListener("abort", () => abandoned());
      arrived();
      return new Promise<Response>(() => {});
    },
  });
  try {
    const base = required(contextFilterEnvironment(`http://127.0.0.1:${String(upstream.port)}`).ANTHROPIC_BASE_URL);
    const giveUp = new AbortController();
    const call = fetch(`${base}/v1/models`, { signal: giveUp.signal }).catch((error: unknown) => error);
    await arrival;
    giveUp.abort();
    expect(await call).toBeInstanceOf(Error);
    await abandonment;
    expect(await (await fetch(`${base}/v1/after`)).text()).toBe("still here");
    expect(warned).not.toHaveBeenCalled();
  } finally {
    warned.mockRestore();
    await upstream.stop(true);
  }
});

test("each upstream keeps one address however its trailing slashes are written, a call's own route is new each time, and only Anthropic's own API is marked first party", async () => {
  const upstream = await startUpstream();
  try {
    const plain = contextFilterEnvironment(upstream.url);
    expect(contextFilterEnvironment(`${upstream.url}//`)).toEqual(plain);
    expect(Object.keys(plain)).toEqual(["ANTHROPIC_BASE_URL", "NO_PROXY"]);
    expect(plain.ANTHROPIC_BASE_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f-]{36}$/);
    expect(plain.NO_PROXY).toBe("127.0.0.1");
    const scoped = contextFilterEnvironment(upstream.url, newWireScope("call-2", {}));
    const noted = contextFilterEnvironment(upstream.url, undefined, []);
    for (const routed of [scoped, noted]) {
      expect(routed.ANTHROPIC_BASE_URL).toMatch(new RegExp(`^${required(plain.ANTHROPIC_BASE_URL)}/[0-9a-f-]{36}$`));
    }
    expect(scoped.ANTHROPIC_BASE_URL).not.toBe(noted.ANTHROPIC_BASE_URL);
    const anthropic = contextFilterEnvironment(undefined);
    expect(Object.keys(anthropic)).toEqual(["ANTHROPIC_BASE_URL", "NO_PROXY", "_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL"]);
    expect(anthropic._CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL).toBe("1");
    expect(contextFilterEnvironment("https://api.anthropic.com/")._CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL).toBe("1");
    expect(contextFilterEnvironment("https://anthropic.example.com")._CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL).toBeUndefined();
    expect(contextFilterEnvironment("not a url")._CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL).toBeUndefined();
  } finally {
    await upstream.stop();
  }
});

test("a call's notes reach the model through its route for a day, and a route older than a day is forgotten", async () => {
  const upstream = await startUpstream();
  const turn = user([text("hello")]);
  const body = JSON.stringify({ model: OLDER, messages: [turn] });
  const start = Date.parse("2026-03-01T00:00:00Z");
  try {
    setSystemTime(new Date(start));
    const dayAndAMoment = required(contextFilterEnvironment(upstream.url, undefined, [noteOn(turn, "OLDEST NOTE")]).ANTHROPIC_BASE_URL);
    setSystemTime(new Date(start + 1));
    const day = required(contextFilterEnvironment(upstream.url, undefined, [noteOn(turn, "DAY OLD NOTE")]).ANTHROPIC_BASE_URL);
    setSystemTime(new Date(start + 1 + DAY_MS));
    const fresh = required(contextFilterEnvironment(upstream.url, undefined, [noteOn(turn, "FRESH NOTE")]).ANTHROPIC_BASE_URL);
    setSystemTime();
    for (const base of [dayAndAMoment, day, fresh]) await postJson(base, "/v1/messages", body);
    expect(upstream.seen.map(seen => (JSON.parse(seen.body) as { messages: { content: { text: string }[] }[] }).messages[0]?.content.map(block => block.text)))
      .toEqual([["hello"], ["hello", "DAY OLD NOTE"], ["hello", "FRESH NOTE"]]);
  } finally {
    setSystemTime();
    await upstream.stop();
  }
});

test("a call's route puts what reaches the upstream, and what the filter took out, on that call's wire log", async () => {
  const upstream = await startUpstream();
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  const exchanges: WireExchange[] = [];
  const uninstall = installWireCapture(exchange => exchanges.push(exchange));
  try {
    const base = required(contextFilterEnvironment(upstream.url, newWireScope("call-3", { character: "ada" })).ANTHROPIC_BASE_URL);
    const response = await postJson(base, "/v1/messages", JSON.stringify({ messages: [user([text("<system-reminder>x</system-reminder>"), text("hi")])] }));
    expect(response.status).toBe(201);
    await response.text();
    const unrouted = await fetch(`${required(contextFilterEnvironment(upstream.url).ANTHROPIC_BASE_URL)}/v1/models`);
    await unrouted.text();
    await until(() => exchanges.some(exchange => exchange.method === "POST"), "the upstream call reaching the wire log", 3_000);
  } finally {
    uninstall();
    warned.mockRestore();
    await upstream.stop();
  }
  expect(exchanges.map(exchange => [exchange.call_id, exchange.character, exchange.method, exchange.url, exchange.status_text])).toEqual([
    ["call-3", "ada", "FILTER", `${upstream.url}/v1/messages`, "removed 1 part the CLI added (system reminder)"],
    ["call-3", "ada", "POST", `${upstream.url}/v1/messages`, "Created"],
  ]);
});

test("the filter's server does not keep the process running", async () => {
  const child = Bun.spawn([process.execPath, "-e", [
    `import { contextFilterEnvironment } from ${JSON.stringify(join(import.meta.dir, "../src/llm/providers/claude_agent_injections.ts"))};`,
    "const base = contextFilterEnvironment(\"http://127.0.0.1:9\").ANTHROPIC_BASE_URL;",
    "const answer = await fetch(`${new URL(base).origin}/unknown`);",
    "console.log(answer.status);",
  ].join("\n")], { cwd: join(import.meta.dir, ".."), stdin: "ignore", stdout: "pipe", stderr: "inherit", timeout: 15_000 });
  const [code, stdout] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  expect([code, child.signalCode, stdout]).toEqual([0, null, "404\n"]);
}, 20_000);
