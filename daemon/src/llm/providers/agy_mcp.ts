import { randomUUID } from "node:crypto";

import { shoreLog } from "../../log.ts";
import type { SessionUpdate } from "../acp/types.ts";
import type { ContentBlock } from "../../engine/types.ts";
import type { ToolDefinition } from "../types.ts";

export const AGY_MCP_SERVER = "shore";
export const AGY_MCP_TOOL = "call_mcp_tool";
export const AGY_LIST_TOOL = "list_tools";
export const AGY_RESULT_CEILING_BYTES = 9_000;
export const AGY_IMAGE_CEILING_BYTES = 9_000;
export const AGY_MEDIA_FILE_BYTES = 20 * 1024 * 1024;
export const AGY_MEDIA_FOLDER = "shore";

const CONVERSATION = "antigravity.google/conversation_id";
const MCP_VERSION = "2025-06-18";
const METHOD_NOT_FOUND = -32601;
const LISTED = [{
  name: AGY_LIST_TOOL,
  description: "List the tools Shore gives this conversation, with the arguments each one takes.",
  inputSchema: { type: "object", properties: {} },
}];

export const AGY_NO_TURN = "Shore is not running a turn in this conversation, so it has no tools for it here.";
export const AGY_NO_RESULT = "Shore has no result for this call. It answers a call here only once it has run it.";

function described(tool: ToolDefinition): string {
  return [`## ${tool.name}`, "", tool.description, "", `Arguments, as a JSON Schema: ${JSON.stringify(tool.input_schema)}`].join("\n");
}

const MEDIA_FILES = `Your own \`read_file\` opens only the files a tool result tells you to open with it: read any other file with Shore's \`read\`. Shore's \`read\` also takes sound files and whole videos: it saves a copy, and its result names the copy for you to open with \`read_file\`, which lets you hear the sound, or watch the video with its sound.`;

export function agyToolGuide(offered: readonly ToolDefinition[]): string {
  return [
    "# Tools",
    "",
    `You have the tools below. To use one, call \`${AGY_MCP_TOOL}\` with \`ServerName\` set to \`${AGY_MCP_SERVER}\`, \`ToolName\` set to the tool's name as it is written here, and \`Arguments\` set to a JSON object of its arguments, \`{}\` when it takes none. \`${AGY_MCP_SERVER}\` has no resources, so \`list_resources\` and \`read_resource\` find nothing there.`,
    ...(offered.some((tool) => tool.name === "read") ? ["", MEDIA_FILES] : []),
    "",
    offered.map(described).join("\n\n"),
  ].join("\n");
}

function listing(offered: readonly ToolDefinition[]): string {
  const guide = agyToolGuide(offered);
  if (Buffer.byteLength(guide) <= AGY_RESULT_CEILING_BYTES) return guide;
  return `The tools Shore gives this conversation are: ${offered.map((tool) => tool.name).join(", ")}. Each one is described, with the arguments it takes, under "# Tools" in your instructions.`;
}

export function agyPromptWith(systemPrompt: string, offered: readonly ToolDefinition[]): string {
  return offered.length === 0 ? systemPrompt : `${systemPrompt}\n\n${agyToolGuide(offered)}`;
}

export interface ShoreCall {
  name: string;
  input: unknown;
}

export function agyMcpCall(update: SessionUpdate): ShoreCall | undefined {
  const raw = update.rawInput as Record<string, unknown> | null | undefined;
  const name = raw?.["ToolName"];
  if (update.name !== AGY_MCP_TOOL || raw?.["ServerName"] !== AGY_MCP_SERVER || typeof name !== "string") return undefined;
  return { name, input: raw["Arguments"] ?? {} };
}

export type AgyToolContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

export interface AgyToolAnswer {
  content: AgyToolContent[];
  failed: boolean;
}

function saying(text: string, failed: boolean): AgyToolAnswer {
  return { content: [{ type: "text", text }], failed };
}

export function agyAnswerOf(result: ContentBlock): AgyToolAnswer {
  if (result.type !== "tool_result") return saying("", true);
  const failed = result.is_error === true;
  if (typeof result.content === "string") return saying(result.content, failed);
  return {
    content: result.content.flatMap((block): AgyToolContent[] => {
      if (block.type === "text") return [{ type: "text", text: block.text }];
      if (block.type === "image") return [{ type: "image", data: block.source.data, mimeType: block.source.media_type }];
      return [];
    }),
    failed,
  };
}

interface Slot {
  id: string;
  name: string;
  answer?: AgyToolAnswer;
  take?: (answer: AgyToolAnswer) => void;
}

interface OpenTurn {
  offered: readonly ToolDefinition[];
  slots: Slot[];
}

export class AgyToolDesk {
  readonly #turns = new Map<string, OpenTurn>();

  open(sessionId: string, offered: readonly ToolDefinition[]): void {
    this.#turns.set(sessionId, { offered, slots: [] });
  }

  close(sessionId: string): void {
    for (const slot of this.#turns.get(sessionId)?.slots ?? []) slot.take?.(saying(AGY_NO_RESULT, true));
    this.#turns.delete(sessionId);
  }

  expect(sessionId: string, id: string, name: string): void {
    this.#turns.get(sessionId)?.slots.push({ id, name });
  }

  leave(sessionId: string, id: string, answer: AgyToolAnswer): void {
    const slots = this.#turns.get(sessionId)?.slots ?? [];
    const at = slots.findIndex((candidate) => candidate.id === id);
    const slot = slots[at];
    if (slot === undefined) return;
    if (slot.take === undefined) {
      slot.answer = answer;
      return;
    }
    slots.splice(at, 1);
    slot.take(answer);
  }

  drop(sessionId: string, id: string): void {
    const slots = this.#turns.get(sessionId)?.slots ?? [];
    const at = slots.findIndex((slot) => slot.id === id);
    const slot = slots[at];
    if (slot === undefined) return;
    slots.splice(at, 1);
    if (slot.take !== undefined) slot.take(saying(AGY_NO_RESULT, true));
    else if (slot.answer !== undefined) shoreLog.warn(`agy: agy did not collect what ${slot.name} returned, so the model did not see it`);
  }

  async collect(sessionId: unknown, name: string): Promise<AgyToolAnswer> {
    const turn = typeof sessionId === "string" ? this.#turns.get(sessionId) : undefined;
    if (turn === undefined) return saying(AGY_NO_TURN, true);
    const at = turn.slots.findIndex((candidate) => candidate.name === name && candidate.take === undefined);
    const slot = turn.slots[at];
    if (slot !== undefined) {
      if (slot.answer === undefined) {
        return await new Promise((resolve) => {
          slot.take = resolve;
        });
      }
      turn.slots.splice(at, 1);
      return slot.answer;
    }
    if (name === AGY_LIST_TOOL) return saying(listing(turn.offered), false);
    if (turn.offered.some((tool) => tool.name === name)) return saying(AGY_NO_RESULT, true);
    const names = turn.offered.map((tool) => tool.name);
    return saying(`${name} is not a tool Shore gives this conversation. The tools it gives are: ${names.join(", ")}`, true);
  }
}

interface Rpc {
  id?: unknown;
  method?: unknown;
  params?: { protocolVersion?: unknown; name?: unknown; _meta?: Record<string, unknown> } | undefined;
}

async function answerTo(desk: AgyToolDesk, message: Rpc): Promise<{ result: unknown } | { error: { code: number; message: string } }> {
  const params = message.params;
  if (message.method === "initialize") {
    return { result: { protocolVersion: params?.protocolVersion ?? MCP_VERSION, capabilities: { tools: {} }, serverInfo: { name: AGY_MCP_SERVER, version: "1" } } };
  }
  if (message.method === "ping") return { result: {} };
  if (message.method === "tools/list") return { result: { tools: LISTED } };
  if (message.method === "tools/call") {
    const answer = await desk.collect(params?._meta?.[CONVERSATION], String(params?.name));
    return { result: { content: answer.content, isError: answer.failed } };
  }
  return { error: { code: METHOD_NOT_FOUND, message: `Method not found: ${String(message.method)}` } };
}

export type AgyToolHandler = (request: Request) => Promise<Response>;

export function agyToolHandler(desk: AgyToolDesk, token: string): AgyToolHandler {
  return async (request) => {
    if (new URL(request.url).pathname !== `/${token}`) return new Response(null, { status: 404 });
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
    const message = await request.json().catch(() => undefined) as Rpc | null | undefined;
    if (typeof message !== "object" || message === null) return new Response(null, { status: 400 });
    if (message.id === undefined) return new Response(null, { status: 202 });
    return Response.json({ jsonrpc: "2.0", id: message.id, ...await answerTo(desk, message) });
  };
}

export interface AgyToolServer {
  url: string;
  close: () => void;
}

export type AgyServe = (handler: AgyToolHandler) => AgyToolServer;

export function serveAgyTools(handler: AgyToolHandler): AgyToolServer {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handler });
  server.unref();
  return {
    url: `http://127.0.0.1:${String(server.port)}`,
    close: () => {
      void server.stop(true);
    },
  };
}

export function agyToolServer(desk: AgyToolDesk, serve: AgyServe): AgyToolServer {
  const token = randomUUID();
  const served = serve(agyToolHandler(desk, token));
  return { url: `${served.url}/${token}`, close: served.close };
}

export function agyMcpConfig(url: string): string {
  return `${JSON.stringify({ mcpServers: { [AGY_MCP_SERVER]: { url } } }, null, 2)}\n`;
}
