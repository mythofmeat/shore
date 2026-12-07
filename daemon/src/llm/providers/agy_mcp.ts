import { randomUUID } from "node:crypto";

import { shoreLog } from "../../log.ts";
import type { SessionUpdate } from "../acp/types.ts";
import type { ContentBlock } from "../../engine/types.ts";
import { toolResultText, type ToolDefinition } from "../types.ts";
import type { ShoreCall } from "./agy_tools.ts";

export const AGY_MCP_SERVER = "shore";
export const AGY_MCP_TOOL = "call_mcp_tool";
export const AGY_LIST_TOOL = "list_tools";

const OFFERED = "mcp__";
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

export function agyOffered(tools: readonly ToolDefinition[] | undefined): ToolDefinition[] {
  return (tools ?? []).filter((tool) => tool.name.startsWith(OFFERED));
}

function described(tool: ToolDefinition): string {
  return [`## ${tool.name}`, "", tool.description, "", `Arguments, as a JSON Schema: ${JSON.stringify(tool.input_schema)}`].join("\n");
}

export function agyToolGuide(offered: readonly ToolDefinition[]): string {
  return [
    "# More tools",
    "",
    `Besides the functions you can call directly, you have the tools below. To use one, call \`${AGY_MCP_TOOL}\` with \`ServerName\` set to \`${AGY_MCP_SERVER}\`, \`ToolName\` set to the tool's name as it is written here, and \`Arguments\` set to a JSON object of its arguments, \`{}\` when it takes none.`,
    "",
    offered.map(described).join("\n\n"),
  ].join("\n");
}

export function agyPromptWith(systemPrompt: string, offered: readonly ToolDefinition[]): string {
  return offered.length === 0 ? systemPrompt : `${systemPrompt}\n\n${agyToolGuide(offered)}`;
}

export function agyMcpCall(update: SessionUpdate): ShoreCall | undefined {
  const raw = update.rawInput as Record<string, unknown> | null | undefined;
  const name = raw?.["ToolName"];
  if (update.name !== AGY_MCP_TOOL || raw?.["ServerName"] !== AGY_MCP_SERVER || typeof name !== "string") return undefined;
  return { name, input: raw["Arguments"] ?? {} };
}

export interface AgyToolAnswer {
  text: string;
  failed: boolean;
}

export function agyAnswerOf(result: ContentBlock): AgyToolAnswer {
  if (result.type !== "tool_result") return { text: "", failed: true };
  return { text: toolResultText(result.content), failed: result.is_error === true };
}

interface Waiting {
  name: string;
  answer: AgyToolAnswer;
}

interface OpenTurn {
  offered: readonly ToolDefinition[];
  ready: Waiting[];
}

export class AgyToolDesk {
  readonly #turns = new Map<string, OpenTurn>();

  open(sessionId: string, offered: readonly ToolDefinition[]): void {
    this.#turns.set(sessionId, { offered, ready: [] });
  }

  close(sessionId: string): void {
    this.#turns.delete(sessionId);
  }

  leave(sessionId: string, name: string, answer: AgyToolAnswer): () => void {
    const ready = this.#turns.get(sessionId)?.ready ?? [];
    const left = { name, answer };
    ready.push(left);
    return () => {
      const at = ready.indexOf(left);
      if (at < 0) return;
      ready.splice(at, 1);
      shoreLog.warn(`agy: agy did not collect what ${name} returned, so the model did not see it`);
    };
  }

  collect(sessionId: unknown, name: string): AgyToolAnswer {
    const turn = typeof sessionId === "string" ? this.#turns.get(sessionId) : undefined;
    if (turn === undefined) return { text: AGY_NO_TURN, failed: true };
    const at = turn.ready.findIndex((left) => left.name === name);
    const left = turn.ready[at];
    if (left !== undefined) {
      turn.ready.splice(at, 1);
      return left.answer;
    }
    if (name === AGY_LIST_TOOL) return { text: agyToolGuide(turn.offered), failed: false };
    if (turn.offered.some((tool) => tool.name === name)) return { text: AGY_NO_RESULT, failed: true };
    const names = turn.offered.map((tool) => tool.name);
    return { text: `${name} is not a tool Shore gives this conversation. The tools it gives are: ${names.join(", ")}`, failed: true };
  }
}

interface Rpc {
  id?: unknown;
  method?: unknown;
  params?: { protocolVersion?: unknown; name?: unknown; _meta?: Record<string, unknown> } | undefined;
}

function answerTo(desk: AgyToolDesk, message: Rpc): { result: unknown } | { error: { code: number; message: string } } {
  const params = message.params;
  if (message.method === "initialize") {
    return { result: { protocolVersion: params?.protocolVersion ?? MCP_VERSION, capabilities: { tools: {} }, serverInfo: { name: AGY_MCP_SERVER, version: "1" } } };
  }
  if (message.method === "ping") return { result: {} };
  if (message.method === "tools/list") return { result: { tools: LISTED } };
  if (message.method === "tools/call") {
    const answer = desk.collect(params?._meta?.[CONVERSATION], String(params?.name));
    return { result: { content: [{ type: "text", text: answer.text }], isError: answer.failed } };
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
    return Response.json({ jsonrpc: "2.0", id: message.id, ...answerTo(desk, message) });
  };
}

export type AgyServe = (handler: AgyToolHandler) => string;

export function serveAgyTools(handler: AgyToolHandler): string {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handler });
  server.unref();
  return `http://127.0.0.1:${String(server.port)}`;
}

export function agyToolsUrl(desk: AgyToolDesk, serve: AgyServe): string {
  const token = randomUUID();
  return `${serve(agyToolHandler(desk, token))}/${token}`;
}

export function agyMcpConfig(url: string): string {
  return `${JSON.stringify({ mcpServers: { [AGY_MCP_SERVER]: { url } } }, null, 2)}\n`;
}
