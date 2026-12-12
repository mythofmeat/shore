import { afterAll, expect, test } from "bun:test";
import { readThreadsIndex } from "../src/engine/threads.ts";
import type { GenerateResponse, SidecarProvider, SidecarRequest } from "../src/llm/types.ts";
import type { ServerMessage } from "../src/protocol/server.ts";
import { eventsForResponse } from "./support/stream.ts";
import { afterFirstChat } from "./support/chat_world.ts";
import { restoreTestEnv } from "./support/env.ts";
import { chatLogRows } from "./support/chat_logs.ts";

const KEY_ENV = "SHORE_WAKE_START_THREAD_KEY";

afterAll(restoreTestEnv);

function shell(id: string, command: string): GenerateResponse["content_blocks"][number] {
  return { type: "tool_use", id, name: "bash", input: { command } };
}

const START_AND_EDIT: GenerateResponse["content_blocks"] = [
  shell("start", "shore self thread start lighthouse --label 'The lighthouse story' --opening 'The lamp was already lit when we got there.'"),
  shell("edit", "shore self thread edit lighthouse --purpose \"The keeper's winter, a chapter at a time.\""),
];

function threadToolsProvider(toolResults: string[], calls: GenerateResponse["content_blocks"] = START_AND_EDIT): SidecarProvider {
  const reply = (request: SidecarRequest): GenerateResponse => {
    const waking = request.context?.call_type.startsWith("wake") === true;
    const tail = request.messages.at(-1)?.content;
    const results = Array.isArray(tail) ? tail.filter((block) => block.type === "tool_result") : [];
    for (const result of results) toolResults.push(JSON.stringify(result));
    const call = waking ? calls[toolResults.length] : undefined;
    const blocks: GenerateResponse["content_blocks"] = call === undefined
      ? [{ type: "text", text: waking ? "Done." : "hello" }]
      : [call];
    return {
      model: request.model,
      content: blocks.flatMap((block) => block.type === "text" ? [block.text] : []).join(""),
      content_blocks: blocks,
      finish_reason: call === undefined ? "end_turn" : "tool_use",
      usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 },
      timing: { total_ms: 1, time_to_first_token_ms: 1 },
    };
  };
  return { generate: async (request) => reply(request), stream: (request) => eventsForResponse(reply(request)) };
}

test("a thread started and edited on a wake opens with her message, takes the edit and shows up for the user, as in chat", async () => {
  const toolResults: string[] = [];
  const events: ServerMessage[] = [];
  await afterFirstChat({
    name: "wake-start-thread",
    keyEnv: KEY_ENV,
    provider: threadToolsProvider(toolResults),
    tools: ["bash"],
    autonomy: true,
    model: { maxToolRounds: 3 },
    emitEvent: (event) => events.push(event),
  }, async ({ config, runtime }) => {
    expect(runtime.autonomy.wakeNow("ada")).toBeDefined();
    await runtime.autonomy.runDue();

    expect(toolResults).toHaveLength(2);
    expect(toolResults[0]).toContain('Started the thread \\"lighthouse\\"');
    expect(toolResults[1]).toContain('Changed the thread \\"lighthouse\\": purpose set.');
    const threads = await readThreadsIndex(config.dirs.data, "ada");
    expect(threads?.threads.find((thread) => thread.id === "lighthouse")).toMatchObject({
      label: "The lighthouse story", purpose: "The keeper's winter, a chapter at a time.", created_by: "character", compaction: true,
    });
    const thread = await runtime.registry.getOrCreate("ada", "lighthouse");
    expect(thread.messages().map((message) => [message.role, message.content])).toEqual([
      ["assistant", "The lamp was already lit when we got there."],
    ]);
    expect(events.filter((event) => event.type === "new_message" && event.thread === "lighthouse")).toHaveLength(1);
    expect(events.filter((event) => event.type === "threads_changed")).toEqual([
      { type: "threads_changed", character: "ada", thread: "one-offs" },
      { type: "threads_changed", character: "ada", thread: "lighthouse" },
      { type: "threads_changed", character: "ada", thread: "lighthouse" },
    ]);
  });
});

test("a thread started with tags carries them in the user's thread list, spelled as another thread already has them, and a tag that can't be used starts nothing", async () => {
  const toolResults: string[] = [];
  const start = (id: string, name: string, tags: readonly string[]): GenerateResponse["content_blocks"][number] =>
    shell(id, `shore self thread start ${name} --label ${name}${tags.map((tag) => ` --tag '${tag}'`).join("")}`);
  await afterFirstChat({
    name: "start-thread-tags",
    keyEnv: KEY_ENV,
    provider: threadToolsProvider(toolResults, [
      start("a", "lighthouse", [" Projects ", "sea"]),
      start("b", "harbor", ["projects"]),
      start("c", "quay", ["p".repeat(65)]),
      start("d", "pier", []),
    ]),
    tools: ["bash"],
    autonomy: true,
    model: { maxToolRounds: 5 },
  }, async ({ config, runtime }) => {
    expect(runtime.autonomy.wakeNow("ada")).toBeDefined();
    await runtime.autonomy.runDue();

    const said = toolResults.map((result) => (JSON.parse(result) as { content: string }).content);
    expect(said).toHaveLength(4);
    expect(said[0]).toContain('Started the thread "lighthouse" (lighthouse). It\'s in peggy\'s thread list, tagged Projects, sea, and peggy decides when to switch to it; you\'re still in this thread.');
    expect(said[1]).toContain("It's in peggy's thread list, tagged Projects, and");
    expect(said[2]).toContain("a tag can be at most 64 characters");
    expect(said[2]).not.toContain("Started");
    expect(said[3]).toContain("It's in peggy's thread list, and peggy decides");
    const index = await readThreadsIndex(config.dirs.data, "ada");
    expect(index?.threads.map((thread) => [thread.id, thread.tags])).toEqual([["main", undefined], ["one-offs", undefined], ["lighthouse", ["Projects", "sea"]], ["harbor", ["Projects"]], ["pier", undefined]]);
    expect(await chatLogRows(config.dirs.data, "ada", "SELECT id, tags, kind FROM threads ORDER BY id")).toEqual([
      { id: "harbor", tags: '["Projects"]', kind: null },
      { id: "lighthouse", tags: '["Projects","sea"]', kind: null },
      { id: "main", tags: "[]", kind: "home" },
      { id: "one-offs", tags: "[]", kind: "scheduled" },
      { id: "pier", tags: "[]", kind: null },
    ]);
  });
});
