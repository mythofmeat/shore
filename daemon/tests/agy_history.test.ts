import { expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { shoreLog } from "../src/log.ts";
import { AbortError } from "../src/llm/abort.ts";
import type { AcpContent } from "../src/llm/acp/types.ts";
import { sessionKey } from "../src/llm/providers/agent_sessions.ts";
import { AgyProvider } from "../src/llm/providers/agy.ts";
import { AgyConnection, AgyUnavailable } from "../src/llm/providers/agy_connection.ts";
import { agentFile, agyPaths } from "../src/llm/providers/agy_profile.ts";
import { ADDED_MESSAGES_CLOSE, ADDED_MESSAGES_OPEN, EARLIER_MESSAGES_CLOSE, EARLIER_MESSAGES_OPEN, agyOpening } from "../src/llm/providers/agy_prompt.ts";
import { agyAgentHash, agyChain, agyFootprintParts, agyMessageHash, readAgyBook, readAgyStore, writeAgyStore, type AgyBook, type AgyThread } from "../src/llm/providers/agy_sessions.ts";
import type { SidecarRequest, WireMessage } from "../src/llm/types.ts";
import { footprintsOf } from "../src/storage/footprints.ts";
import { closeStorageConnections } from "../src/storage/store.ts";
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
      case "session/fork": return [["fork", id]];
      case "session/prompt": return [["prompt", id, params?.["prompt"]]];
      case "session/close": return [["close", id]];
      case "session/set_config_option": return [["set", id, params?.["configId"], params?.["value"]]];
      case "session/cancel": return [["cancel", id]];
      default: return [];
    }
  });
}

function copies(w: World): AgyThread[] {
  return readAgyStore(agyPaths(w.root).sessions).snapshots[KEY] ?? [];
}

function said(text: string): AcpContent[] {
  return [{ type: "text", text }];
}

function point(sessionId: string, messages: WireMessage[], agent = ADA): AgyThread {
  return { sessionId, agent, count: messages.length, chain: agyChain(messages.map(agyMessageHash)) };
}

function recorded(sessionId: string, messages: WireMessage[], agent = ADA): AgyBook {
  return { [KEY]: point(sessionId, messages, agent) };
}

const FIRST = [user("hello")];
const NEXT = [user("hello"), assistant("ok"), user("next")];

async function restarted(w: World): Promise<void> {
  const client = await w.connection.client();
  client.close();
  await client.finished;
  await Bun.sleep(5);
}

test("the next message in a thread goes to the session the thread has, as that message alone, however Shore dressed the reply it kept, once a copy of the session as it stood is kept and put away", async () => {
  const w = world({ turns: [{ steps: [{ thought: "Greeting." }, { text: "hi " }, { text: "there" }] }, { steps: [{ text: "fine" }] }] });
  expect(await reply(w.provider, request(FIRST))).toBe("hi there");
  expect(w.book()).toEqual(recorded("fake-session-1", [user("hello"), assistant("hi there")]));
  const kept: WireMessage = { role: "assistant", content: [{ type: "thinking", thinking: "Greeting." }, { type: "text", text: "hi there\n" }] };
  expect(await reply(w.provider, request([user("hello"), kept, user("how are you?")]))).toBe("fine");
  expect(did(w.fake)).toEqual([
    ["new"],
    ["prompt", "fake-session-1", said("hello")],
    ["fork", "fake-session-1"],
    ["close", "fake-fork-1"],
    ["prompt", "fake-session-1", said("how are you?")],
  ]);
  expect(w.book()).toEqual(recorded("fake-session-1", [user("hello"), assistant("hi there"), user("how are you?"), assistant("fine")]));
  expect(copies(w)).toEqual([point("fake-fork-1", [user("hello"), assistant("hi there")])]);
});

test("messages that joined the thread since the reply go along with the new one, marked as added", async () => {
  const w = world();
  await reply(w.provider, request(FIRST));
  const note: WireMessage = { role: "system", content: [{ type: "text", text: "Ada is on holiday." }] };
  await reply(w.provider, request([user("hello"), assistant("ok"), note, user("where are you?")]));
  expect(did(w.fake).slice(4)).toEqual([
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
    ["fork", "fake-session-1"],
    ["close", "fake-fork-1"],
    ["set", "fake-session-1", "thought_level", "low"],
    ["prompt", "fake-session-1", said("next")],
  ]);
  expect(w.fake.started).toHaveLength(2);
  expect(await reply(w.provider, request([...NEXT, assistant("ok"), user("third")], low))).toBe("ok");
  expect(did(w.fake).slice(8)).toEqual([["fork", "fake-session-1"], ["close", "fake-fork-2"], ["prompt", "fake-session-1", said("third")]]);
  const later = world({}, undefined, w);
  expect(await reply(later.provider, request([...NEXT, assistant("ok"), user("third"), assistant("ok"), user("fourth")], { context }))).toBe("ok");
  expect(did(w.fake).slice(11)).toEqual([
    ["load", "fake-session-1", agyPaths(w.root).cwd],
    ["fork", "fake-session-1"],
    ["close", "fake-fork-3"],
    ["prompt", "fake-session-1", said("fourth")],
  ]);
  expect(w.fake.started).toHaveLength(3);
});

test("where a character's workspace is does not matter to a turn that has none of agy's own tools, which runs nothing there: one that names another workspace goes on in the thread's session", async () => {
  const w = world();
  await reply(w.provider, request(FIRST));
  await reply(w.provider, request(NEXT, { context: { ...SIDE, workspace_dir: "/home/ada/ws" } }));
  expect(did(w.fake)).toEqual([["new"], ["prompt", "fake-session-1", said("hello")], ["fork", "fake-session-1"], ["close", "fake-fork-1"], ["prompt", "fake-session-1", said("next")]]);
  expect(w.fake.sessions.map((session) => session.cwd)).toEqual([agyPaths(w.root).cwd]);
});

test("anything but the same conversation going on, with no copy kept from before the change, puts the thread's session away as a copy and starts a new one that holds the earlier messages in its system prompt, with the newest message alone as its first prompt", async () => {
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
    expect([what, copies(w)]).toEqual([what, [point("fake-session-1", [user("hello"), assistant("ok")])]]);
  }
  expect(agyOpening(cases[1]?.[1].messages ?? [])).toEqual({
    earlier: 2,
    history: `${EARLIER_MESSAGES_OPEN}<message from="user">\nhello!\n</message>\n<message from="assistant">\nok\n</message>\n${EARLIER_MESSAGES_CLOSE}`,
    prompt: said("next"),
  });
  expect(agyOpening(cases[0]?.[1].messages ?? [])).toEqual({ earlier: 0, history: "", prompt: said("hello") });
});

test("a turn that fails after agy got it ends the session, and next time the thread goes on in a copy of the one it kept from before that turn, sent the message again on its own", async () => {
  const w = world({ turns: [{ steps: [{ text: "ok" }] }, { steps: [{ text: "half" }], error: { code: -32603, message: "Internal error" } }] });
  await reply(w.provider, request(FIRST));
  await rejectionOf(reply(w.provider, request(NEXT)));
  expect(did(w.fake).slice(2)).toEqual([["fork", "fake-session-1"], ["close", "fake-fork-1"], ["prompt", "fake-session-1", said("next")], ["close", "fake-session-1"]]);
  expect(w.book()).toEqual({});
  expect(await reply(w.provider, request(NEXT))).toBe("ok");
  expect(did(w.fake).slice(6)).toEqual([["fork", "fake-fork-1"], ["prompt", "fake-fork-2", said("next")]]);
  expect(w.book()).toEqual(recorded("fake-fork-2", [...NEXT, assistant("ok")]));
  expect(copies(w).map((copy) => copy.sessionId)).toEqual(["fake-fork-1"]);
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
    ["fork", "fake-session-1"],
    ["close", "fake-fork-1"],
    ["set", "fake-session-1", "thought_level", "low"],
    ["load", "fake-session-1", agyPaths(w.root).cwd],
    ["set", "fake-session-1", "thought_level", "low"],
    ["prompt", "fake-session-1", said("next")],
  ]);
  expect(copies(w).map((copy) => copy.sessionId)).toEqual(["fake-fork-1"]);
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
  writeAgyStore(agyPaths(w.root).sessions, { threads: gone, snapshots: {} });
  const ended = spyOn(w.connection, "end");
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    expect(await reply(w.provider, request(NEXT))).toBe("ok");
    expect(ended.mock.calls).toEqual([["gone"]]);
    expect(warned.mock.calls.map((args: unknown[]) => String(args[0]))).toEqual(["agy: could not load the session it had for this thread (session/load: Session not found: gone); starting a new one"]);
  } finally {
    warned.mockRestore();
  }
  expect(did(w.fake)).toEqual([["load", "gone", agyPaths(w.root).cwd], ["new"], ["prompt", "fake-session-1", agyOpening(NEXT).prompt]]);
  expect(w.book()[KEY]?.sessionId).toBe("fake-session-1");
  const stuck = world({ silent: ["session/load"] }, 50);
  mkdirSync(stuck.root, { recursive: true });
  writeAgyStore(agyPaths(stuck.root).sessions, { threads: gone, snapshots: {} });
  expect(await rejectionOf(reply(stuck.provider, request(NEXT)))).toBeInstanceOf(AgyUnavailable);
  expect(stuck.book()).toEqual(gone);
  expect(did(stuck.fake)).toEqual([["load", "gone", agyPaths(stuck.root).cwd]]);
});

test("a session agy no longer has gives way to the copy kept from before the newest message, if agy still has that, which is given what came after it", async () => {
  const w = world();
  await reply(w.provider, request(FIRST));
  await reply(w.provider, request(NEXT));
  await restarted(w);
  w.fake.sessions.splice(0);
  const before = did(w.fake).length;
  const third = [...NEXT, assistant("ok"), user("third")];
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    expect(await reply(w.provider, request(third))).toBe("ok");
    expect(warned).toHaveBeenCalledTimes(1);
  } finally {
    warned.mockRestore();
  }
  expect(did(w.fake).slice(before)).toEqual([
    ["load", "fake-session-1", agyPaths(w.root).cwd],
    ["fork", "fake-fork-1"],
    ["prompt", "fake-fork-2", said(`${ADDED_MESSAGES_OPEN}<message from="user">\nnext\n</message>\n<message from="assistant">\nok\n</message>\n${ADDED_MESSAGES_CLOSE}third`)],
  ]);
  expect(w.book()).toEqual(recorded("fake-fork-2", [...third, assistant("ok")]));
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

test("a second turn in a thread whose turn is still running gets a session of its own that is closed after it, the thread's own is untouched, and once the first is stopped the thread goes on from the copy kept before it", async () => {
  const w = world({ turns: [{ steps: [{ text: "ok" }] }, { steps: [{ text: "slow" }, { hold: true }] }, { steps: [{ text: "quick" }] }] });
  await reply(w.provider, request(FIRST));
  const before = w.book();
  const stop = new AbortController();
  const slow = w.provider.stream(request(NEXT), stop.signal)[Symbol.asyncIterator]();
  await slow.next();
  expect(await slow.next()).toEqual({ done: false, value: { type: "text", text: "slow" } });
  expect(await reply(w.provider, request(NEXT))).toBe("quick");
  expect(did(w.fake).slice(2)).toEqual([
    ["fork", "fake-session-1"],
    ["close", "fake-fork-1"],
    ["prompt", "fake-session-1", said("next")],
    ["new"],
    ["prompt", "fake-session-2", agyOpening(NEXT).prompt],
    ["close", "fake-session-2"],
  ]);
  expect(w.book()).toEqual(before);
  stop.abort();
  expect(await rejectionOf(slow.next())).toBeInstanceOf(AbortError);
  expect(did(w.fake).slice(8)).toEqual([["cancel", "fake-session-1"], ["close", "fake-session-1"]]);
  expect(w.book()).toEqual({});
  expect(await reply(w.provider, request(NEXT))).toBe("ok");
  expect(did(w.fake).slice(10)).toEqual([["fork", "fake-fork-1"], ["prompt", "fake-fork-2", said("next")]]);
  expect(w.book()).toEqual(recorded("fake-fork-2", [...NEXT, assistant("ok")]));
});

test("each thread, and each kind of call in it, has a session of its own", async () => {
  const w = world();
  await reply(w.provider, request(FIRST));
  await reply(w.provider, request(FIRST, { context: { ...SIDE, thread: "other" } }));
  await reply(w.provider, request(FIRST, { context: { ...SIDE, call_type: "handover" } }));
  await reply(w.provider, request(FIRST, { context: { ...SIDE, thread: "main" } }));
  expect(did(w.fake).filter((step) => (step as string[])[0] !== "prompt")).toEqual([["new"], ["new"], ["new"], ["new"]]);
  expect(Object.fromEntries(Object.entries(w.book()).map(([key, thread]) => [key, thread.sessionId]))).toEqual({
    [sessionKey("ada", "", "main")]: "fake-session-4",
    [sessionKey("ada", "", "other")]: "fake-session-2",
    [KEY]: "fake-session-1",
    [sessionKey("ada", "", "side", "handover")]: "fake-session-3",
  });
});

test("a reply in a thread a wake opened continues the wake's session", async () => {
  const w = world();
  await reply(w.provider, request(FIRST, { context: { ...SIDE, call_type: "wake" } }));
  await reply(w.provider, request(NEXT));
  expect(did(w.fake).filter((step) => (step as string[])[0] === "new")).toHaveLength(1);
  expect(did(w.fake)).toContainEqual(["fork", "fake-session-1"]);
  expect(Object.keys(w.book())).toEqual([KEY]);
});

const TAKES: FakeAcpScript = { turns: [{ steps: [{ text: "ok" }] }, { steps: [{ text: "first take" }] }, { steps: [{ text: "second take" }] }, { steps: [{ text: "on from the first" }] }] };

test("a regenerated reply goes on in a copy of the thread's session from before the message it answers, sent that message again on its own, and going back to the reply it replaced goes on in that reply's own session", async () => {
  const w = world(TAKES);
  const info = spyOn(shoreLog, "info").mockImplementation(() => {});
  try {
    await reply(w.provider, request(FIRST));
    expect(await reply(w.provider, request(NEXT))).toBe("first take");
    expect(await reply(w.provider, request(NEXT))).toBe("second take");
    expect(did(w.fake).slice(5)).toEqual([["close", "fake-session-1"], ["fork", "fake-fork-1"], ["prompt", "fake-fork-2", said("next")]]);
    expect(w.book()).toEqual(recorded("fake-fork-2", [...NEXT, assistant("second take")]));
    expect(copies(w)).toEqual([point("fake-fork-1", [user("hello"), assistant("ok")]), point("fake-session-1", [...NEXT, assistant("first take")])]);
    const back = request([...NEXT, assistant("first take"), user("more")]);
    expect(await reply(w.provider, back)).toBe("on from the first");
    expect(did(w.fake).slice(8)).toEqual([["close", "fake-fork-2"], ["fork", "fake-session-1"], ["prompt", "fake-fork-3", said("more")]]);
    expect(w.book()).toEqual(recorded("fake-fork-3", [...back.messages, assistant("on from the first")]));
    expect(w.fake.sessions.map((session) => session.sessionId)).toEqual(["fake-session-1"]);
    expect(info.mock.calls.map((args: unknown[]) => String(args[0])).filter((line) => line.includes("copy"))).toEqual([
      "agy: carried this thread on from a copy of its session kept when it held 2 messages",
      "agy: carried this thread on from a copy of its session kept when it held 4 messages",
    ]);
  } finally {
    info.mockRestore();
  }
});

test("an edited newest message goes on in the copy from before it, as that message alone", async () => {
  const w = world();
  await reply(w.provider, request(FIRST));
  await reply(w.provider, request(NEXT));
  await reply(w.provider, request([user("hello"), assistant("ok"), user("next, but kinder")]));
  expect(did(w.fake).slice(5)).toEqual([["close", "fake-session-1"], ["fork", "fake-fork-1"], ["prompt", "fake-fork-2", said("next, but kinder")]]);
});

test("a copy agy can't make is gone without it: the turn goes on in the thread's session and the log says a regenerated reply will start a new session", async () => {
  const script: FakeAcpScript = {};
  const w = world(script);
  await reply(w.provider, request(FIRST));
  script.forkError = { code: -32603, message: "Internal error" };
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    expect(await reply(w.provider, request(NEXT))).toBe("ok");
    expect(warned.mock.calls.map((args: unknown[]) => String(args[0]))).toEqual([
      "agy: could not keep a copy of this thread's session before its newest message (session/fork: Internal error), so regenerating the reply to it starts a new session",
    ]);
  } finally {
    warned.mockRestore();
  }
  expect(did(w.fake).slice(2)).toEqual([["fork", "fake-session-1"], ["prompt", "fake-session-1", said("next")]]);
  expect(copies(w)).toEqual([]);
  expect(w.book()).toEqual(recorded("fake-session-1", [...NEXT, assistant("ok")]));
});

test("a kept copy agy can no longer go on from is let go, and the thread starts a new session instead", async () => {
  const script: FakeAcpScript = {};
  const w = world(script);
  await reply(w.provider, request(FIRST));
  await reply(w.provider, request(NEXT));
  script.forkError = { code: -32002, message: "Session not found: fake-fork-1" };
  const ended = spyOn(w.connection, "end");
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    expect(await reply(w.provider, request(NEXT))).toBe("ok");
    expect(warned.mock.calls.map((args: unknown[]) => String(args[0]))).toEqual([
      "agy: could not carry this thread on from the copy of its session Shore kept (session/fork: Session not found: fake-fork-1); starting a new one",
    ]);
  } finally {
    warned.mockRestore();
  }
  expect(ended.mock.calls).toEqual([["fake-fork-1"]]);
  expect(did(w.fake).slice(5)).toEqual([["close", "fake-session-1"], ["fork", "fake-fork-1"], ["new"], ["prompt", "fake-session-2", agyOpening(NEXT).prompt]]);
  expect(copies(w)).toEqual([point("fake-session-1", [...NEXT, assistant("ok")])]);
  expect(w.book()).toEqual(recorded("fake-session-2", [...NEXT, assistant("ok")]));
});

test("a thread keeps the copies from before its five newest messages, and each one older than those is ended", async () => {
  const w = world();
  const ended = spyOn(w.connection, "end");
  let messages: WireMessage[] = [];
  for (let turn = 1; turn <= 7; turn += 1) {
    messages = [...messages, user(`message ${String(turn)}`)];
    await reply(w.provider, request(messages));
    messages = [...messages, assistant("ok")];
  }
  expect(copies(w).map((copy) => [copy.sessionId, copy.count])).toEqual([["fake-fork-2", 4], ["fake-fork-3", 6], ["fake-fork-4", 8], ["fake-fork-5", 10], ["fake-fork-6", 12]]);
  expect(ended.mock.calls).toEqual([["fake-fork-1"]]);
});

test("an agy that does not answer Shore's asking for a copy fails the turn, as with any request it leaves unanswered, and the thread keeps its session and its copies as they were", async () => {
  const script: FakeAcpScript = {};
  const w = world(script, 50);
  await reply(w.provider, request(FIRST));
  script.silent = ["session/fork"];
  const keeping = await rejectionOf(reply(w.provider, request(NEXT)));
  expect(keeping).toBeInstanceOf(AgyUnavailable);
  expect((keeping as Error).message.startsWith("agy did not answer Shore's session/fork request")).toBe(true);
  expect(w.book()).toEqual(recorded("fake-session-1", [user("hello"), assistant("ok")]));
  expect(copies(w)).toEqual([]);
  script.silent = [];
  await Bun.sleep(5);
  await reply(w.provider, request(NEXT));
  script.silent = ["session/fork"];
  const going = await rejectionOf(reply(w.provider, request(NEXT)));
  expect(going).toBeInstanceOf(AgyUnavailable);
  expect((going as Error).message.startsWith("agy did not answer Shore's session/fork request")).toBe(true);
  expect(copies(w).map((copy) => copy.sessionId)).toEqual(["fake-fork-1", "fake-session-1"]);
  expect(w.book()).toEqual({});
});

test("a regenerated reply that fails leaves the thread with no session of its own, only the copies, so the next try goes back to the copy again", async () => {
  const w = world({ turns: [{ steps: [{ text: "ok" }] }, { steps: [{ text: "first take" }] }, { steps: [{ text: "half" }], error: { code: -32603, message: "Internal error" } }] });
  await reply(w.provider, request(FIRST));
  await reply(w.provider, request(NEXT));
  await rejectionOf(reply(w.provider, request(NEXT)));
  expect(w.book()).toEqual({});
  expect(copies(w).map((copy) => copy.sessionId)).toEqual(["fake-fork-1", "fake-session-1"]);
  expect(await reply(w.provider, request(NEXT))).toBe("ok");
  expect(did(w.fake).slice(-2)).toEqual([["fork", "fake-fork-1"], ["prompt", "fake-fork-3", said("next")]]);
});

test("each turn notes its thread's session and how many messages came before it, so a purge knows which sessions and kept copies hold the turn", async () => {
  const data = testTmp(`agy-history-footprints-${String(folders)}`);
  mkdirSync(data, { recursive: true });
  const w = world();
  const ledger = { ...SIDE, ledger: join(data, "ledger.jsonl") };
  await reply(w.provider, request(FIRST, { context: { ...ledger, attempt: "at_1" } }));
  await reply(w.provider, request(NEXT, { context: { ...ledger, attempt: "at_2" } }));
  await reply(w.provider, request([...NEXT, assistant("ok"), user("more")], { context: { ...SIDE, attempt: "at_3" } }));
  const noted = footprintsOf(data, { character: "ada", thread: "side", turns: ["at_1", "at_2", "at_3"] }).toSorted((a, b) => a.turn.localeCompare(b.turn)).map((each) => [each.turn, each.kind, agyFootprintParts(each.value)]);
  const key = sessionKey("ada", ledger.ledger, "side");
  expect(noted).toEqual([["at_1", "agy", { key, before: 0 }], ["at_2", "agy", { key, before: 2 }]]);
  closeStorageConnections();
});
