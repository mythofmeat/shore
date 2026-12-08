import type { AgyVerdict } from "./agy_tools.ts";

export const AGY_HOOKS_NAME = "shore";
export const AGY_HOOK_COMMAND = "agy-hook";
export const AGY_HOOK_TIMEOUT_SECS = 600;
export const AGY_HOOK_PATH = "hook";

export const AGY_NO_TURN_FOR_CALL = "Shore is not running a turn in this conversation, so it lets no call run here.";

export interface AgyHookEvent {
  before: boolean;
  id: string;
  name: string;
  args: Record<string, unknown>;
  result?: string;
  error?: string;
}

export interface AgyHookAfter {
  overwriteResult?: string;
}

export type AgyHookAnswer = AgyVerdict | AgyHookAfter;

export type AgyHookHandler = (event: AgyHookEvent) => Promise<AgyHookAnswer>;

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function agyHookEvent(payload: unknown): { sessionId: string; event: AgyHookEvent } | undefined {
  const said = record(payload);
  const call = record(said["toolCall"]);
  const sessionId = text(said["conversationId"]);
  const id = text(call["id"]);
  const name = text(call["name"]);
  const before = said["hookEventName"] === "PreToolUse";
  if (sessionId === undefined || id === undefined || name === undefined || (!before && said["hookEventName"] !== "PostToolUse")) return undefined;
  const result = text(said["result"]);
  const error = text(said["error"]);
  return {
    sessionId,
    event: { before, id, name, args: record(call["args"]), ...(result === undefined ? {} : { result }), ...(error === undefined ? {} : { error }) },
  };
}

export class AgyHookDesk {
  readonly #turns = new Map<string, AgyHookHandler>();

  open(sessionId: string, handler: AgyHookHandler): () => void {
    this.#turns.set(sessionId, handler);
    return () => {
      if (this.#turns.get(sessionId) === handler) this.#turns.delete(sessionId);
    };
  }

  async answer(payload: unknown): Promise<AgyHookAnswer> {
    const asked = agyHookEvent(payload);
    const handler = asked === undefined ? undefined : this.#turns.get(asked.sessionId);
    if (asked !== undefined && handler !== undefined) return await handler(asked.event);
    return record(payload)["hookEventName"] === "PostToolUse" ? {} : { decision: "deny", reason: AGY_NO_TURN_FOR_CALL };
  }
}

function quoted(word: string): string {
  return `'${word.replaceAll("'", "'\\''")}'`;
}

export function agyHookCommand(shore: string, url: string): string {
  return `exec ${quoted(shore)} ${AGY_HOOK_COMMAND} ${quoted(url)}`;
}

export function agyHooksFile(command: string, tools: readonly string[]): string {
  const asked = [{ matcher: tools.join("|"), hooks: [{ type: "command", command, timeout: AGY_HOOK_TIMEOUT_SECS }] }];
  return `${JSON.stringify({ [AGY_HOOKS_NAME]: { PreToolUse: asked, PostToolUse: asked } }, null, 2)}\n`;
}
