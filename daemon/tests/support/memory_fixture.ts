import { join } from "node:path";
import { HISTORY_DB_FILE, HistoryStore } from "../../src/engine/history_store.ts";
import type { ShoreRuntime } from "../../src/runtime.ts";
import type { SidecarProvider } from "../../src/llm/types.ts";
import type { ContentBlock, Message } from "../../src/engine/types.ts";
import { MessageStore } from "../../src/engine/message_store.ts";
import { asConversation } from "./storage.ts";

export const cacheFixture: SidecarProvider["generate"] = (request) => Promise.resolve({
  content: "", content_blocks: [], finish_reason: "end_turn", model: request.model,
  usage: { input_tokens: 1, output_tokens: 0, cache_read_tokens: 100, cache_creation_tokens: 0 },
  timing: { total_ms: 1, time_to_first_token_ms: 1 },
});

export function seedArchivedSegment(runtime: ShoreRuntime, character: string): void {
  const store = HistoryStore.open(join(runtime.registry.globalConfig().dirs.data, HISTORY_DB_FILE));
  try {
    store.putSegment(character, 0, { file: HISTORY_DB_FILE, compacted_at: "2026-09-01T12:00:00Z", label: "Recovery fixture" }, [{ msg_id: "archived-fixture-message", role: "user", content: "Archived message from an earlier session", content_blocks: [{ type: "text", text: "Archived message from an earlier session" }], images: [], timestamp: "2026-09-01T11:00:00Z" }]);
  } finally { store.close(); }
}

export async function seedOldChatLogSearch(runtime: ShoreRuntime, character: string): Promise<void> {
  const at = "2026-11-01T12:00:00.000Z";
  const said = (msg_id: string, role: Message["role"], content_blocks: ContentBlock[]): Message => ({
    msg_id, role, content: content_blocks.flatMap((block) => block.type === "text" ? [block.text] : []).join(""), images: [], content_blocks, timestamp: at,
  });
  const store = await MessageStore.load(asConversation(join(runtime.registry.globalConfig().dirs.data, character, "threads", "main", "active.jsonl")));
  for (const message of [
    said("old-search-ask", "user", [{ type: "text", text: "Find the earlier session." }]),
    said("old-search-call", "assistant", [{ type: "tool_use", id: "chat-log-search", name: "chat_logs", input: { action: "search", query: "earlier session", all_time: true } }]),
    said("old-search-result", "user", [{ type: "tool_result", tool_use_id: "chat-log-search", content: "2026-09-01 Tue 11:00  user: Archived message from an earlier session  archived-fixture-message" }]),
    said("old-search-reply", "assistant", [{ type: "text", text: "Found it with the chat log fixture." }]),
  ]) await store.append(message);
}
