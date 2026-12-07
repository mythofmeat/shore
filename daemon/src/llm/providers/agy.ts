import { AbortError } from "../abort.ts";
import type { PermissionOutcome, PermissionRequest, SessionUpdate } from "../acp/types.ts";
import { systemToText, type GenerateResponse, type SidecarProvider, type SidecarRequest, type StreamEvent } from "../types.ts";
import { required } from "../../util/required.ts";
import type { ContentBlock } from "../../engine/types.ts";
import { AgyUnavailable, sharedAgyConnection, type AgyConnection, type AgySession } from "./agy_connection.ts";
import { agyPrompt } from "./agy_prompt.ts";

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

async function choose(connection: AgyConnection, { client, session }: AgySession, configId: string, value: string | undefined): Promise<void> {
  const current = session.configOptions?.find((option) => option.id === configId)?.currentValue;
  if (value === undefined || value === current) return;
  await connection.request(client, "session/set_config_option", { sessionId: session.sessionId, configId, value });
}

export class AgyProvider implements SidecarProvider {
  readonly #connection: AgyConnection;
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
    const opened = await this.#connection.session({ systemPrompt: systemToText(req.system), tools: [], cwd: req.context?.workspace_dir });
    const { client, session } = opened;
    await choose(this.#connection, opened, "model", req.model);
    await choose(this.#connection, opened, "thought_level", req.provider_options?.reasoning_effort);
    const stop = new AbortController();
    const mailbox = new Mailbox();
    const turn = client.prompt(session.sessionId, agyPrompt(req.messages), {
      update: (update) => {
        mailbox.put(update);
      },
      permission: refuse,
    }, { signal: signal === undefined ? stop.signal : AbortSignal.any([signal, stop.signal]), cancelGraceMs: this.#cancelGraceMs });
    const closed = (): void => {
      mailbox.close();
    };
    turn.then(closed, closed);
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
    const result = await turn.catch((error: unknown) => {
      if (signal?.aborted === true) throw new AbortError();
      throw error;
    });
    if (result.stopReason === "cancelled") throw new AbortError();
    if (result.usage === undefined && content.startsWith("⚠")) throw new AgyUnavailable(`agy could not run the turn: ${content}`);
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
