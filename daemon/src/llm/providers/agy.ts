import { shoreLog } from "../../log.ts";
import { AbortError } from "../abort.ts";
import { AcpError } from "../acp/client.ts";
import { describeError } from "../errors.ts";
import type { PermissionOutcome, PermissionRequest, SessionUpdate } from "../acp/types.ts";
import { systemToText, type GenerateResponse, type SidecarProvider, type SidecarRequest, type StreamEvent } from "../types.ts";
import { required } from "../../util/required.ts";
import type { ContentBlock } from "../../engine/types.ts";
import { AgyUnavailable, sharedAgyConnection, type AgyConnection, type AgySession, type AgySessionSpec } from "./agy_connection.ts";
import { agyPrompt } from "./agy_prompt.ts";
import { agyAgentHash, agyChain, agyMessageHash, continuesThread, readAgyBook, writeAgyBook, type AgyBook } from "./agy_sessions.ts";
import { conversationKey } from "./claude_agent.ts";

export const AGY_CANCEL_GRACE_MS = 10_000;

export interface AgyProviderDeps {
  connection?: AgyConnection;
  cancelGraceMs?: number;
  now?: () => number;
}

class Mailbox {
  readonly #updates: SessionUpdate[] = [];
  #wake: (() => void) | undefined;
  #closed = false;

  put(update: SessionUpdate): void {
    this.#updates.push(update);
    this.#wake?.();
  }

  close(): void {
    this.#closed = true;
    this.#wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<SessionUpdate> {
    while (!this.#closed || this.#updates.length > 0) {
      const update = this.#updates.shift();
      if (update === undefined) {
        await new Promise<void>((resolve) => {
          this.#wake = resolve;
        });
      } else yield update;
    }
  }
}

const CHUNKS: Record<string, "text" | "thinking"> = { agent_message_chunk: "text", agent_thought_chunk: "thinking" };
const NO_USAGE = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0 };

function refuse(request: PermissionRequest): PermissionOutcome {
  const option = request.options.find((candidate) => candidate.kind === "reject_once");
  return option === undefined ? { outcome: "cancelled" } : { outcome: "selected", optionId: option.optionId };
}

function chunkText(update: SessionUpdate): string {
  return (update.content as { text?: string } | undefined)?.text ?? "";
}

interface Turn {
  key: string;
  ours: boolean;
  agent: string;
  hashes: string[];
  opened?: AgySession;
  seen: number;
  continued: boolean;
  sent: boolean;
  reply?: string;
}

export class AgyProvider implements SidecarProvider {
  readonly #connection: AgyConnection;
  readonly #busy = new Set<string>();
  readonly #cancelGraceMs: number;
  readonly #now: () => number;

  constructor(deps: AgyProviderDeps = {}) {
    this.#connection = deps.connection ?? sharedAgyConnection();
    this.#cancelGraceMs = deps.cancelGraceMs ?? AGY_CANCEL_GRACE_MS;
    this.#now = deps.now ?? Date.now;
  }

  async *stream(req: SidecarRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
    const startedAt = this.#now();
    let firstTokenAt = 0;
    let content = "";
    yield { type: "start", model: req.model };
    const spec: AgySessionSpec = { systemPrompt: systemToText(req.system), tools: [], cwd: req.context?.workspace_dir };
    const key = conversationKey(req);
    const turn: Turn = { key, ours: !this.#busy.has(key), agent: agyAgentHash(spec), hashes: req.messages.map(agyMessageHash), seen: 0, continued: false, sent: false };
    if (turn.ours) this.#busy.add(key);
    try {
      const opened = await this.#open(turn, spec);
      const { client, session } = opened;
      await this.#connection.configure(opened, "model", req.model);
      await this.#connection.configure(opened, "thought_level", req.provider_options?.reasoning_effort);
      const stop = new AbortController();
      const mailbox = new Mailbox();
      turn.sent = true;
      const prompted = client.prompt(session.sessionId, agyPrompt(req.messages.slice(turn.seen), turn.continued), {
        update: (update) => {
          mailbox.put(update);
        },
        permission: refuse,
      }, { signal: signal === undefined ? stop.signal : AbortSignal.any([signal, stop.signal]), cancelGraceMs: this.#cancelGraceMs });
      const closed = (): void => {
        mailbox.close();
      };
      prompted.then(closed, closed);
      try {
        for await (const update of mailbox) {
          const type = CHUNKS[update.sessionUpdate];
          const text = chunkText(update);
          if (type === undefined || text === "") continue;
          if (firstTokenAt === 0) firstTokenAt = this.#now();
          if (type === "text") content += text;
          yield { type, text };
        }
      } finally {
        stop.abort();
      }
      const result = await prompted.catch((error: unknown) => {
        if (signal?.aborted === true) throw new AbortError();
        throw error;
      });
      if (result.stopReason === "cancelled") throw new AbortError();
      if (result.usage === undefined && content.startsWith("⚠")) throw new AgyUnavailable(`agy could not run the turn: ${content}`);
      turn.reply = content;
      const total = this.#now() - startedAt;
      yield {
        type: "done",
        content,
        finish_reason: result.stopReason,
        usage: {
          input_tokens: result.usage?.inputTokens ?? 0,
          output_tokens: result.usage?.outputTokens ?? 0,
          cache_read_tokens: result.usage?.cachedReadTokens ?? 0,
          cache_creation_tokens: result.usage?.cachedWriteTokens ?? 0,
        },
        timing: { total_ms: total, time_to_first_token_ms: firstTokenAt === 0 ? total : firstTokenAt - startedAt },
      };
    } finally {
      this.#settle(turn);
    }
  }

  async #open(turn: Turn, spec: AgySessionSpec): Promise<AgySession> {
    const path = this.#connection.paths.sessions;
    const thread = turn.ours ? readAgyBook(path)[turn.key] : undefined;
    if (thread !== undefined && continuesThread(thread, turn.agent, turn.hashes)) {
      try {
        turn.opened = await this.#connection.load(thread.sessionId, spec.cwd);
        turn.seen = thread.count;
        turn.continued = true;
        return turn.opened;
      } catch (error) {
        if (!(error instanceof AcpError)) throw error;
        shoreLog.warn(`agy: could not load the session it had for this thread (${error.message}); starting a new one`);
      }
    }
    if (thread !== undefined) this.#forget(path, turn.key, thread.sessionId);
    turn.opened = await this.#connection.session(spec);
    shoreLog.info(`agy: started a new session with ${String(turn.hashes.length)} messages in its first prompt`);
    return turn.opened;
  }

  #forget(path: string, key: string, sessionId: string): void {
    this.#connection.end(sessionId);
    const book = readAgyBook(path);
    if (book[key]?.sessionId !== sessionId) return;
    delete book[key];
    this.#save(path, book);
  }

  #save(path: string, book: AgyBook): void {
    try {
      writeAgyBook(path, book);
    } catch (error) {
      shoreLog.warn(`agy: could not write down which session each thread has, so a thread may start a new one next time: ${describeError(error)}`);
    }
  }

  #settle(turn: Turn): void {
    if (turn.ours) this.#busy.delete(turn.key);
    if (turn.opened === undefined) return;
    const path = this.#connection.paths.sessions;
    const { sessionId } = turn.opened.session;
    if (turn.ours && turn.reply !== undefined) {
      const hashes = [...turn.hashes, agyMessageHash({ role: "assistant", content: [{ type: "text", text: turn.reply }] })];
      this.#save(path, { ...readAgyBook(path), [turn.key]: { sessionId, agent: turn.agent, count: hashes.length, chain: agyChain(hashes) } });
      return;
    }
    if (turn.ours && !turn.sent && turn.continued) return;
    this.#forget(path, turn.key, sessionId);
  }

  async generate(req: SidecarRequest, signal?: AbortSignal): Promise<GenerateResponse> {
    if (req.context?.call_type === "keepalive") {
      return { content: "", content_blocks: [], finish_reason: "keepalive", usage: NO_USAGE, timing: { total_ms: 0, time_to_first_token_ms: 0 }, model: req.model };
    }
    let thinking = "";
    let last: StreamEvent | undefined;
    for await (const event of this.stream(req, signal)) {
      if (event.type === "thinking") thinking += event.text;
      last = event;
    }
    const done = required(last) as Extract<StreamEvent, { type: "done" }>;
    const blocks: ContentBlock[] = [];
    if (thinking !== "") blocks.push({ type: "thinking", thinking });
    if (done.content !== "") blocks.push({ type: "text", text: done.content });
    return { content: done.content, content_blocks: blocks, finish_reason: done.finish_reason, usage: done.usage, timing: done.timing, model: req.model };
  }
}
