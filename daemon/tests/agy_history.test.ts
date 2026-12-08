import { expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";

import { shoreLog } from "../src/log.ts";
import { AbortError } from "../src/llm/abort.ts";
import type { AcpContent } from "../src/llm/acp/types.ts";
import { sessionKey } from "../src/llm/providers/agent_sessions.ts";
import { AgyProvider } from "../src/llm/providers/agy.ts";
import { AgyConnection, AgyUnavailable } from "../src/llm/providers/agy_connection.ts";
import { agentFile, agyPaths } from "../src/llm/providers/agy_profile.ts";
import { ADDED_MESSAGES_CLOSE, ADDED_MESSAGES_OPEN, EARLIER_MESSAGES_CLOSE, EARLIER_MESSAGES_OPEN, agyOpening } from "../src/llm/providers/agy_prompt.ts";
import { agyAgentHash, agyChain, agyMessageHash, readAgyBook, writeAgyBook, type AgyBook } from "../src/llm/providers/agy_sessions.ts";
import type { SidecarRequest, WireMessage } from "../src/llm/types.ts";
import { fakeAcp, type FakeAcp, type FakeAcpScript } from "../src/testing/fake_acp_agent.ts";
import { agyOnPath, noAgyRuns, noAgyServe } from "./support/agy.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

const KEY = sessionKey("ada", "", "side");
const ADA = agyAgentHash({ systemPrompt: "You are Ada." });

let folders = 0;

interface World {
  fake: FakeAcp;
  root: string;
  connection: AgyConnection;
  provider: AgyProvider;
  book: () => AgyBook;
}

function world(script: FakeAcpScript = {}, answerWithinMs?: number, over?: Pick<World, "fake" | "root">): World {
  folders += 1;
  const root = over?.root ?? testTmp(`agy-history-${String(folders)}`);
  const fake = over?.fake ?? fakeAcp(script);
  const connection = new AgyConnection({ agy: agyOnPath, run: noAgyRuns, serve: noAgyServe, start: fake.start, root: () => root, env: () => ({}), ...(answerWithinMs === undefined ? {} : { answerWithinMs }) });
  return { fake, root, connection, provider: new AgyProvider({ connection, cancelGraceMs: 200 }), book: () => readAgyBook(agyPaths(root).sessions) };
}

function user(text: string): WireMessage {
  return { role: "user", content: [{ type: "text", text }] };
}

function assistant(text: string): WireMessage {
  return { role: "assistant", content: [{ type: "text", text }] };
}

const SIDE = { character: "ada", call_type: "message", thinking_enabled: true, thread: "side" };

function request(messages: WireMessage[], over: Partial<SidecarRequest> = {}): SidecarRequest {
  return {
    sdk: "agy", model: "gemini-4-hydrogen", api_key: "", messages,
    system: [{ text: "You are Ada.", label: "character" }],
    max_tokens: 1000, reasoning_replay: "none", context: SIDE,
    ...over,
  };
}

async function reply(provider: AgyProvider, req: SidecarRequest, signal?: AbortSignal): Promise<string> {
  let text = "";
  for await (const event of provider.stream(req, signal)) if (event.type === "text") text += event.text;
  return text;
}

function did(fake: FakeAcp): unknown[] {
  return fake.received.flatMap(({ method, params }) => {
    const id = params?.["sessionId"];
    switch (method) {
      case "session/new": return [["new"]];
      case "session/load": return [["load", id, params?.["cwd"]]];
      case "session/prompt": return [["prompt", id, params?.["prompt"]]];
      case "session/close": return [["close", id]];
      case "session/set_config_option": return [["set", id, params?.["configId"], params?.["value"]]];
      case "session/cancel": return [["cancel", id]];
      default: return [];
    }
  });
}

function said(text: string): AcpContent[] {
  return [{ type: "text", text }];
}

function recorded(sessionId: string, messages: WireMessage[], agent = ADA): AgyBook {
  return { [KEY]: { sessionId, agent, count: messages.length, chain: agyChain(messages.map(agyMessageHash)) } };
}

const FIRST = [user("hello")];
const NEXT = [user("hello"), assistant("ok"), user("next")];

async function restarted(w: World): Promise<void> {
  const client = await w.connection.client();
  client.close();
  await client.finished;
  await Bun.sleep(5);
}

test("the next message in a thread goes to the session the thread has, as that message alone, however Shore dressed the reply it kept", async () => {
  const w = world({ turns: [{ steps: [{ thought: "Greeting." }, { text: "hi " }, { text: "there" }] }, { steps: [{ text: "fine" }] }] });
  expect(await reply(w.provider, request(FIRST))).toBe("hi there");
  expect(w.book()).toEqual(recorded("fake-session-1", [user("hello"), assistant("hi there")]));
  const kept: WireMessage = { role: "assistant", content: [{ type: "thinking", thinking: "Greeting." }, { type: "text", text: "hi there\n" }] };
  expect(await reply(w.provider, request([user("hello"), kept, user("how are you?")]))).toBe("fine");
  expect(did(w.fake)).toEqual([
    ["new"],
    ["prompt", "fake-session-1", said("hello")],
    ["prompt", "fake-session-1", said("how are you?")],
  ]);
  expect(w.book()).toEqual(recorded("fake-session-1", [user("hello"), assistant("hi there"), user("how are you?"), assistant("fine")]));
});

test("messages that joined the thread since the reply go along with the new one, marked as added", async () => {
  const w = world();
  await reply(w.provider, request(FIRST));
  const note: WireMessage = { role: "system", content: [{ type: "text", text: "Ada is on holiday." }] };
  await reply(w.provider, request([user("hello"), assistant("ok"), note, user("where are you?")]));
  expect(did(w.fake).slice(2)).toEqual([
    ["prompt", "fake-session-1", said(`${ADDED_MESSAGES_OPEN}<message from="system">\nAda is on holiday.\n</message>\n${ADDED_MESSAGES_CLOSE}where are you?`)],
  ]);
  expect(w.book()[KEY]?.count).toBe(5);
});

test("after agy restarts, and after the daemon does, the thread's session is loaded with its agent file written again and goes on, and what agy replays while loading is no part of the reply", async () => {
  const context = { ...SIDE, workspace_dir: "/home/ada/ws" };
  const low = { context, provider_options: { reasoning_effort: "low" } };
  const w = world();
  await reply(w.provider, request(FIRST, low));
  await restarted(w);
  writeFileSync(agyPaths(w.root).agentFile, "left by another thread's session");
  expect(await reply(w.provider, request(NEXT, low))).toBe("ok");
  expect(w.fake.sessions.map((session) => session.loads)).toStrictEqual([[agentFile("You are Ada.")]]);
  expect(did(w.fake)).toEqual([
    ["new"],
    ["set", "fake-session-1", "thought_level", "low"],
    ["prompt", "fake-session-1", said("hello")],
    ["load", "fake-session-1", agyPaths(w.root).cwd],
    ["set", "fake-session-1", "thought_level", "low"],
    ["prompt", "fake-session-1", said("next")],
  ]);
  expect(w.fake.started).toHaveLength(2);
  expect(await reply(w.provider, request([...NEXT, assistant("ok"), user("third")], low))).toBe("ok");
  expect(did(w.fake).slice(6)).toEqual([["prompt", "fake-session-1", said("third")]]);
  const later = world({}, undefined, w);
  expect(await reply(later.provider, request([...NEXT, assistant("ok"), user("third"), assistant("ok"), user("fourth")], { context }))).toBe("ok");
  expect(did(w.fake).slice(7)).toEqual([
    ["load", "fake-session-1", agyPaths(w.root).cwd],
    ["prompt", "fake-session-1", said("fourth")],
  ]);
  expect(w.fake.started).toHaveLength(3);
});

test("where a character's workspace is does not matter to a turn that has none of agy's own tools, which runs nothing there: one that names another workspace goes on in the thread's session", async () => {
  const w = world();
  await reply(w.provider, request(FIRST));
  await reply(w.provider, request(NEXT, { context: { ...SIDE, workspace_dir: "/home/ada/ws" } }));
  expect(did(w.fake)).toEqual([["new"], ["prompt", "fake-session-1", said("hello")], ["prompt", "fake-session-1", said("next")]]);
  expect(w.fake.sessions.map((session) => session.cwd)).toEqual([agyPaths(w.root).cwd]);
});

test("anything but the same conversation going on closes the thread's session and starts a new one that holds the earlier messages in its system prompt, with the newest message alone as its first prompt", async () => {
  const cases: [string, SidecarRequest][] = [
    ["a regenerated reply", request(FIRST)],
    ["an edited earlier message", request([user("hello!"), assistant("ok"), user("next")])],
    ["a reply kept differently from what agy said", request([user("hello"), assistant("okay"), user("next")])],
    ["a changed system prompt", request(NEXT, { system: [{ text: "You are Bea.", label: "character" }] })],
  ];
  for (const [what, next] of cases) {
    const w = world();
    await reply(w.provider, request(FIRST));
    await reply(w.provider, next);
    const opening = agyOpening(next.messages);
    expect([what, did(w.fake)]).toEqual([what, [
      ["new"],
      ["prompt", "fake-session-1", said("hello")],
      ["close", "fake-session-1"],
      ["new"],
      ["prompt", "fake-session-2", opening.prompt],
    ]]);
    const system = next.system?.[0]?.text ?? "";
    expect([what, w.fake.sessions.map((session) => session.agent)]).toEqual([what, [agentFile("You are Ada."), agentFile(opening.history === "" ? system : `${system}\n\n${opening.history}`)]]);
    expect([what, w.book()[KEY]?.sessionId]).toEqual([what, "fake-session-2"]);
    expect([what, w.book()[KEY]?.agent]).toEqual([what, agyAgentHash({ systemPrompt: system })]);
  }
  expect(agyOpening(cases[1]?.[1].messages ?? [])).toEqual({
    earlier: 2,
    history: `${EARLIER_MESSAGES_OPEN}<message from="user">\nhello!\n</message>\n<message from="assistant">\nok\n</message>\n${EARLIER_MESSAGES_CLOSE}`,
    prompt: said("next"),
  });
  expect(agyOpening(cases[0]?.[1].messages ?? [])).toEqual({ earlier: 0, history: "", prompt: said("hello") });
});

test("a turn that fails after agy got it ends the session, so the thread starts over next time", async () => {
  const w = world({ turns: [{ steps: [{ text: "ok" }] }, { steps: [{ text: "half" }], error: { code: -32603, message: "Internal error" } }] });
  await reply(w.provider, request(FIRST));
  await rejectionOf(reply(w.provider, request(NEXT)));
  expect(did(w.fake).slice(2)).toEqual([["prompt", "fake-session-1", said("next")], ["close", "fake-session-1"]]);
  expect(w.book()).toEqual({});
  expect(await reply(w.provider, request(NEXT))).toBe("ok");
  expect(did(w.fake).slice(4)).toEqual([["new"], ["prompt", "fake-session-2", agyOpening(NEXT).prompt]]);
});

test("a first turn that is stopped part-way leaves no session behind", async () => {
  const w = world({ turns: [{ steps: [{ text: "partial" }, { hold: true }] }] });
  const stop = new AbortController();
  const failed = await rejectionOf((async () => {
    for await (const event of w.provider.stream(request(FIRST), stop.signal)) if (event.type === "text") stop.abort();
  })());
  expect(failed).toBeInstanceOf(AbortError);
  expect(did(w.fake)).toEqual([["new"], ["prompt", "fake-session-1", said("hello")], ["cancel", "fake-session-1"], ["close", "fake-session-1"]]);
  expect(w.book()).toEqual({});
});

test("a turn that fails before agy got anything leaves the thread's session as it was, to be loaded once agy is back", async () => {
  const script: FakeAcpScript = {};
  const w = world(script, 50);
  await reply(w.provider, request(FIRST));
  const before = w.book();
  script.silent = ["session/set_config_option"];
  const next = request(NEXT, { provider_options: { reasoning_effort: "low" } });
  expect(await rejectionOf(reply(w.provider, next))).toBeInstanceOf(AgyUnavailable);
  expect(w.book()).toEqual(before);
  expect(w.fake.kills).toBe(1);
  script.silent = [];
  await Bun.sleep(5);
  expect(await reply(w.provider, next)).toBe("ok");
  expect(did(w.fake).slice(2)).toEqual([
    ["set", "fake-session-1", "thought_level", "low"],
    ["load", "fake-session-1", agyPaths(w.root).cwd],
    ["set", "fake-session-1", "thought_level", "low"],
    ["prompt", "fake-session-1", said("next")],
  ]);
});

test("a new session whose turn fails before agy got anything is ended, as the thread has no session to keep", async () => {
  const w = world({ silent: ["session/set_config_option"] }, 50);
  const ended = spyOn(w.connection, "end");
  expect(await rejectionOf(reply(w.provider, request(FIRST, { provider_options: { reasoning_effort: "low" } })))).toBeInstanceOf(AgyUnavailable);
  expect(ended.mock.calls).toEqual([["fake-session-1"]]);
  expect(did(w.fake)).toEqual([["new"], ["set", "fake-session-1", "thought_level", "low"]]);
  expect(w.book()).toEqual({});
});

test("a session agy no longer has is replaced by a new one, and an agy that does not answer the loading fails the turn and keeps the thread's session", async () => {
  const gone = recorded("gone", [user("hello"), assistant("ok")]);
  const w = world();
  mkdirSync(w.root, { recursive: true });
  writeAgyBook(agyPaths(w.root).sessions, gone);
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    expect(await reply(w.provider, request(NEXT))).toBe("ok");
    expect(warned.mock.calls.map((args: unknown[]) => String(args[0]))).toEqual(["agy: could not load the session it had for this thread (session/load: Session not found: gone); starting a new one"]);
  } finally {
    warned.mockRestore();
  }
  expect(did(w.fake)).toEqual([["load", "gone", agyPaths(w.root).cwd], ["new"], ["prompt", "fake-session-1", agyOpening(NEXT).prompt]]);
  expect(w.book()[KEY]?.sessionId).toBe("fake-session-1");
  const stuck = world({ silent: ["session/load"] }, 50);
  mkdirSync(stuck.root, { recursive: true });
  writeAgyBook(agyPaths(stuck.root).sessions, gone);
  expect(await rejectionOf(reply(stuck.provider, request(NEXT)))).toBeInstanceOf(AgyUnavailable);
  expect(stuck.book()).toEqual(gone);
  expect(did(stuck.fake)).toEqual([["load", "gone", agyPaths(stuck.root).cwd]]);
});

test("a turn whose session can't be written down still gives its reply, and says so in the log", async () => {
  const w = world();
  mkdirSync(`${agyPaths(w.root).sessions}.tmp`, { recursive: true });
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    expect(await reply(w.provider, request(FIRST))).toBe("ok");
    expect(warned.mock.calls.map((args: unknown[]) => String(args[0]).split(": ").slice(0, 2).join(": "))).toEqual([
      "agy: could not write down which session each thread has, so a thread may start a new one next time",
    ]);
    expect(w.book()).toEqual({});
    expect(await reply(w.provider, request(NEXT))).toBe("ok");
    expect(did(w.fake)).toEqual([["new"], ["prompt", "fake-session-1", said("hello")], ["new"], ["prompt", "fake-session-2", agyOpening(NEXT).prompt]]);
  } finally {
    warned.mockRestore();
  }
});

test("a second turn in a thread whose turn is still running gets a session of its own that is closed after it, and the thread's own is untouched", async () => {
  const w = world({ turns: [{ steps: [{ text: "ok" }] }, { steps: [{ text: "slow" }, { hold: true }] }, { steps: [{ text: "quick" }] }] });
  await reply(w.provider, request(FIRST));
  const before = w.book();
  const stop = new AbortController();
  const slow = w.provider.stream(request(NEXT), stop.signal)[Symbol.asyncIterator]();
  await slow.next();
  expect(await slow.next()).toEqual({ done: false, value: { type: "text", text: "slow" } });
  expect(await reply(w.provider, request(NEXT))).toBe("quick");
  expect(did(w.fake).slice(2)).toEqual([
    ["prompt", "fake-session-1", said("next")],
    ["new"],
    ["prompt", "fake-session-2", agyOpening(NEXT).prompt],
    ["close", "fake-session-2"],
  ]);
  expect(w.book()).toEqual(before);
  stop.abort();
  expect(await rejectionOf(slow.next())).toBeInstanceOf(AbortError);
  expect(did(w.fake).slice(6)).toEqual([["cancel", "fake-session-1"], ["close", "fake-session-1"]]);
  expect(w.book()).toEqual({});
  expect(await reply(w.provider, request(NEXT))).toBe("ok");
  expect(w.book()).toEqual(recorded("fake-session-3", [...NEXT, assistant("ok")]));
});

test("each thread, and each kind of call in it, has a session of its own", async () => {
  const w = world();
  await reply(w.provider, request(FIRST));
  await reply(w.provider, request(FIRST, { context: { ...SIDE, thread: "other" } }));
  await reply(w.provider, request(FIRST, { context: { ...SIDE, call_type: "wake" } }));
  await reply(w.provider, request(FIRST, { context: { ...SIDE, thread: "main" } }));
  expect(did(w.fake).filter((step) => (step as string[])[0] !== "prompt")).toEqual([["new"], ["new"], ["new"], ["new"]]);
  expect(Object.fromEntries(Object.entries(w.book()).map(([key, thread]) => [key, thread.sessionId]))).toEqual({
    [sessionKey("ada", "", "main")]: "fake-session-4",
    [sessionKey("ada", "", "other")]: "fake-session-2",
    [KEY]: "fake-session-1",
    [sessionKey("ada", "", "side", "wake")]: "fake-session-3",
  });
});
