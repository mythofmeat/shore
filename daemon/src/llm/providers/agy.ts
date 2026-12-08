import { join } from "node:path";

import { resolveShoreDirs } from "../../config/dirs.ts";
import { shoreLog } from "../../log.ts";
import { AbortError } from "../abort.ts";
import { AcpError } from "../acp/client.ts";
import { recordContextSize } from "../context_sizes.ts";
import { describeError } from "../errors.ts";
import type { AcpContent, AcpUsage, PermissionOutcome, PermissionRequest, SessionUpdate } from "../acp/types.ts";
import { retryToolStream } from "../tool_loop.ts";
import { ToolLoopStop } from "../tool_loop_control.ts";
import { systemToText, type GenerateResponse, type SidecarProvider, type SidecarRequest, type StreamEvent, type ToolLoopOptions, type Usage, type WireMessage } from "../types.ts";
import { withResultCeiling } from "../../tools/dispatch.ts";
import type { ToolPhase } from "../../tools/execute.ts";
import { required } from "../../util/required.ts";
import type { ContentBlock } from "../../engine/types.ts";
import { AgyUnavailable, sharedAgyConnection, type AgyConnection, type AgySession, type AgySessionSpec } from "./agy_connection.ts";
import { agyBrain } from "./agy_profile.ts";
import { AGY_IMAGE_CEILING_BYTES, AGY_LIST_TOOL, AGY_MEDIA_FILE_BYTES, AGY_MEDIA_FOLDER, AGY_RESULT_CEILING_BYTES, agyAnswerOf, agyMcpCall, agyPromptWith } from "./agy_mcp.ts";
import { agyOpening, agyPrompt } from "./agy_prompt.ts";
import { agyAgentHash, agyChain, agyMessageHash, continuesThread, readAgyBook, writeAgyBook, type AgyBook } from "./agy_sessions.ts";
import { AgyCall, agyReadsItsOwn } from "./agy_tools.ts";
import type { AgyAccount } from "./agy_usage.ts";
import type { SignInFlow } from "../claude_sign_in.ts";
import { BlockAssembler, conversationKey, TOOL_BUDGET_SPENT } from "./claude_agent.ts";
import { addUsage } from "./generic_loop.ts";

export const AGY_CANCEL_GRACE_MS = 10_000;

export type AgyContextSize = (providerKey: string, model: string, size: number | undefined) => void;

export interface AgyProviderDeps {
  connection?: AgyConnection;
  cancelGraceMs?: number;
  now?: () => number;
  contextSize?: AgyContextSize;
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
const RETRYING = "shore_agy_retrying";
const NO_USAGE = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0 };

function refuse(request: PermissionRequest): PermissionOutcome {
  const option = request.options.find((candidate) => candidate.kind === "reject_once");
  return option === undefined ? { outcome: "cancelled" } : { outcome: "selected", optionId: option.optionId };
}

function chunkText(update: SessionUpdate): string {
  return (update.content as { text?: string } | undefined)?.text ?? "";
}

function usageOf(usage: AcpUsage | undefined): Usage {
  return {
    input_tokens: usage?.inputTokens ?? 0,
    output_tokens: usage?.outputTokens ?? 0,
    cache_read_tokens: usage?.cachedReadTokens ?? 0,
    cache_creation_tokens: usage?.cachedWriteTokens ?? 0,
  };
}

async function between(phase: ToolPhase, req: SidecarRequest): Promise<{ stop: boolean; note: string }> {
  const before = req.messages.map((message) => message.content.length);
  try {
    await phase.beforeTurn?.(req);
  } catch (error) {
    if (!(error instanceof ToolLoopStop)) throw error;
    return { stop: true, note: "" };
  }
  const added = req.messages.flatMap((message, index) => message.content.slice(before[index] ?? 0));
  return { stop: false, note: added.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n") };
}

interface Turn {
  key: string;
  ours: boolean;
  agent: string;
  hashes: string[];
  opened?: AgySession;
  continued: boolean;
  sent: boolean;
  said?: WireMessage[];
}

export class AgyProvider implements SidecarProvider {
  readonly #connection: AgyConnection;
  readonly #busy = new Set<string>();
  readonly #cancelGraceMs: number;
  readonly #now: () => number;
  readonly #contextSize: AgyContextSize;

  constructor(deps: AgyProviderDeps = {}) {
    this.#connection = deps.connection ?? sharedAgyConnection();
    this.#cancelGraceMs = deps.cancelGraceMs ?? AGY_CANCEL_GRACE_MS;
    this.#now = deps.now ?? Date.now;
    this.#contextSize = deps.contextSize ?? ((providerKey, model, size) => {
      recordContextSize(resolveShoreDirs().cache, providerKey, model, size);
    });
  }

  #watch(mailbox: Mailbox): () => void {
    return this.#connection.watch((notice) => {
      mailbox.put({ sessionUpdate: RETRYING, content: { type: "text", text: notice } });
    });
  }

  agyAccount(): Promise<AgyAccount> {
    return this.#connection.account();
  }

  async signIn(): Promise<SignInFlow> {
    const login = await this.#connection.login();
    return {
      url: login.url,
      state: "",
      close: login.close,
      submit: async (code) => {
        await login.submit(code);
        return {};
      },
    };
  }

  async *stream(req: SidecarRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
    const startedAt = this.#now();
    let firstTokenAt = 0;
    let content = "";
    let size: number | undefined;
    yield { type: "start", model: req.model };
    const spec: AgySessionSpec = { systemPrompt: systemToText(req.system) };
    const key = conversationKey(req);
    const turn: Turn = { key, ours: !this.#busy.has(key), agent: agyAgentHash(spec), hashes: req.messages.map(agyMessageHash), continued: false, sent: false };
    if (turn.ours) this.#busy.add(key);
    try {
      const { opened, prompt } = await this.#open(turn, spec, req.messages);
      const { client, session } = opened;
      await this.#connection.configure(opened, "model", req.model);
      await this.#connection.configure(opened, "thought_level", req.provider_options?.reasoning_effort);
      const stop = new AbortController();
      const mailbox = new Mailbox();
      const unwatch = this.#watch(mailbox);
      turn.sent = true;
      const prompted = client.prompt(session.sessionId, prompt, {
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
          size = update.size ?? size;
          if (update.sessionUpdate === RETRYING) yield { type: "provider_warning", message: text };
          if (type === undefined || text === "") continue;
          if (firstTokenAt === 0) firstTokenAt = this.#now();
          if (type === "text") content += text;
          yield { type, text };
        }
      } finally {
        stop.abort();
        unwatch();
      }
      const result = await prompted.catch((error: unknown) => {
        if (signal?.aborted === true) throw new AbortError();
        throw error;
      });
      if (result.stopReason === "cancelled") throw new AbortError();
      if (result.usage === undefined && content.startsWith("⚠")) throw new AgyUnavailable(`agy could not run the turn: ${content}`);
      turn.said = [{ role: "assistant", content: [{ type: "text", text: content }] }];
      const total = this.#now() - startedAt;
      yield {
        type: "done",
        content,
        finish_reason: result.stopReason,
        usage: usageOf(result.usage),
        timing: { total_ms: total, time_to_first_token_ms: firstTokenAt === 0 ? total : firstTokenAt - startedAt },
      };
    } finally {
      this.#settle(turn);
      this.#contextSize(req.provider_key ?? req.sdk, req.model, size);
    }
  }

  streamWithTools(req: SidecarRequest, phase: ToolPhase, signal?: AbortSignal, options: ToolLoopOptions = {}): AsyncIterable<StreamEvent> {
    return retryToolStream((tools, inner) => this.#withTools(req, tools, inner, options), phase, signal, options.retry);
  }

  async *#withTools(req: SidecarRequest, phase: ToolPhase, signal: AbortSignal, options: ToolLoopOptions): AsyncGenerator<StreamEvent> {
    const startedAt = this.#now();
    let firstTokenAt = 0;
    yield { type: "start", model: req.model };
    const offered = req.tools ?? [];
    const spec: AgySessionSpec = { systemPrompt: agyPromptWith(systemToText(req.system), offered), mcp: offered.length > 0 };
    const key = conversationKey(req);
    const turn: Turn = { key, ours: !this.#busy.has(key), agent: agyAgentHash(spec), hashes: [], continued: false, sent: false };
    if (turn.ours) this.#busy.add(key);
    const cap = req.max_tool_rounds ?? Number.POSITIVE_INFINITY;
    const stopAtCap = options.capBehavior === "stop_after_dispatch";
    let usage: Usage = NO_USAGE;
    let used = 0;
    let size: number | undefined;
    let assembler = new BlockAssembler();
    let text = "";
    let rounds = 0;
    let finish = "end_turn";
    const answer = (reason: string, blocks: ContentBlock[]): GenerateResponse => ({
      model: req.model, content: text, content_blocks: blocks, finish_reason: reason, usage: { ...NO_USAGE }, timing: { total_ms: 0, time_to_first_token_ms: 0 },
    });
    try {
      let prompt: AcpContent[] | undefined;
      let stopped = (await between(phase, req)).stop;
      turn.hashes = req.messages.map(agyMessageHash);
      if (!stopped) {
        const { opened, prompt: first } = await this.#open(turn, spec, req.messages);
        this.#connection.tools.open(opened.session.sessionId, offered);
        await this.#connection.configure(opened, "model", req.model);
        await this.#connection.configure(opened, "thought_level", req.provider_options?.reasoning_effort);
        prompt = first;
      }
      let closing = false;
      while (prompt !== undefined) {
        const { client, session } = required(turn.opened);
        const desk = this.#connection.tools;
        const leg = new AbortController();
        const ending = AbortSignal.any([signal, leg.signal]);
        const mailbox = new Mailbox();
        const calls = new Map<string, AgyCall>();
        let waiting = 0;
        let stir = (): void => {};
        const stirred = (): Promise<void> => new Promise((resolve) => {
          stir = resolve;
        });
        const announced = (update: SessionUpdate): AgyCall => {
          const id = update.toolCallId ?? "";
          const known = calls.get(id);
          if (known !== undefined) return known;
          const call = new AgyCall();
          calls.set(id, call);
          const asked = agyMcpCall(update);
          if (asked === undefined) {
            if (agyReadsItsOwn(update, agyBrain(this.#connection.paths, session.sessionId))) call.allow();
            else call.refuse();
          }
          else if (asked.name === AGY_LIST_TOOL) call.allow();
          else {
            desk.expect(session.sessionId, id, asked.name);
            void call.done.then(() => {
              desk.drop(session.sessionId, id);
              stir();
            });
            waiting += 1;
            mailbox.put({ ...update, sessionUpdate: "tool_call" });
            stir();
          }
          return call;
        };
        const giveUp = (): void => {
          for (const call of calls.values()) call.abandon();
        };
        ending.addEventListener("abort", giveUp);
        const unwatch = this.#watch(mailbox);
        turn.sent = true;
        const prompted = client.prompt(session.sessionId, prompt, {
          update: (update) => {
            if (update.sessionUpdate === "tool_call") announced(update);
            else mailbox.put(update);
            if (update.status === "completed" || update.status === "failed") calls.get(update.toolCallId ?? "")?.finished();
          },
          permission: (request) => announced(request.toolCall).asked(request),
        }, { signal: ending, cancelGraceMs: this.#cancelGraceMs });
        const over = (): void => {
          mailbox.close();
          giveUp();
        };
        prompted.then(over, over);
        prompt = undefined;
        let ended = false;
        try {
          for await (const update of mailbox) {
            const type = CHUNKS[update.sessionUpdate];
            const chunk = chunkText(update);
            if (type !== undefined && chunk !== "") {
              if (firstTokenAt === 0) firstTokenAt = this.#now();
              if (type === "text") text += chunk;
              const event: StreamEvent = { type, text: chunk };
              assembler.absorb(event);
              yield event;
            }
            used = update.used ?? used;
            size = update.size ?? size;
            if (update.sessionUpdate === RETRYING) yield { type: "provider_warning", message: chunk };
            if (update.sessionUpdate !== "tool_call") continue;
            waiting -= 1;
            ended = true;
            if (rounds >= cap) {
              if (!closing) prompt = [{ type: "text", text: TOOL_BUDGET_SPENT }];
              closing = true;
              break;
            }
            if (firstTokenAt === 0) firstTokenAt = this.#now();
            const id = update.toolCallId ?? "";
            const call = required(calls.get(id));
            const use = { id, ...required(agyMcpCall(update)) };
            const event: StreamEvent = { type: "tool_use", ...use };
            assembler.absorb(event);
            yield event;
            const blocks = assembler.finish();
            const round = answer("tool_use", blocks);
            await phase.onTurn?.(round);
            await phase.recordTurn("assistant", blocks);
            req.messages.push({ role: "assistant", content: blocks });
            const brain = agyBrain(this.#connection.paths, session.sessionId);
            const media = brain === undefined ? {} : { media: { folder: join(brain, AGY_MEDIA_FOLDER), maxBytes: AGY_MEDIA_FILE_BYTES } };
            const result = await withResultCeiling(AGY_RESULT_CEILING_BYTES, () => phase.runTool(use), "bytes", { imageBytes: AGY_IMAGE_CEILING_BYTES, ...media });
            desk.leave(session.sessionId, id, agyAnswerOf(result));
            call.allow();
            while (!call.over && waiting === 0) await stirred();
            req.messages.push({ role: "user", content: [result] });
            await phase.recordTurn("user", [result]);
            await phase.afterTurn?.(round);
            rounds += 1;
            assembler = new BlockAssembler();
            text = "";
            const next = stopAtCap && rounds >= cap ? { stop: true, note: "" } : await between(phase, req);
            stopped = next.stop;
            if (stopped) break;
            if (next.note !== "") {
              prompt = [{ type: "text", text: next.note }];
              break;
            }
            ended = false;
          }
        } finally {
          leg.abort();
          unwatch();
        }
        const result = await prompted.catch((error: unknown) => {
          if (signal.aborted) throw new AbortError();
          throw error;
        });
        usage = addUsage(usage, usageOf(result.usage));
        if (ended) continue;
        if (result.stopReason === "cancelled") throw new AbortError();
        if (result.usage === undefined && text.startsWith("⚠")) throw new AgyUnavailable(`agy could not run the turn: ${text}`);
        finish = result.stopReason;
      }
      if (stopped && stopAtCap) finish = "tool_use";
      const blocks = assembler.finish();
      const last = answer(finish, blocks);
      turn.hashes = req.messages.map(agyMessageHash);
      if (!stopped) {
        await phase.onTurn?.(last);
        await phase.afterTurn?.(last);
      }
      turn.said = text.trim() === "" ? [] : [{ role: "assistant", content: [{ type: "text", text }] }];
      const total = this.#now() - startedAt;
      yield {
        type: "done",
        content: text,
        finish_reason: finish,
        content_blocks: blocks,
        usage,
        ...(used === 0 ? {} : { context_usage: { ...NO_USAGE, input_tokens: used } }),
        timing: { total_ms: total, time_to_first_token_ms: firstTokenAt === 0 ? total : firstTokenAt - startedAt },
      };
    } finally {
      this.#settle(turn);
      this.#contextSize(req.provider_key ?? req.sdk, req.model, size);
    }
  }

  async #open(turn: Turn, spec: AgySessionSpec, messages: readonly WireMessage[]): Promise<{ opened: AgySession; prompt: AcpContent[] }> {
    const path = this.#connection.paths.sessions;
    const thread = turn.ours ? readAgyBook(path)[turn.key] : undefined;
    if (thread !== undefined && continuesThread(thread, turn.agent, turn.hashes)) {
      try {
        turn.opened = await this.#connection.load(thread.sessionId, spec);
        turn.continued = true;
        return { opened: turn.opened, prompt: agyPrompt(messages.slice(thread.count)) };
      } catch (error) {
        if (!(error instanceof AcpError)) throw error;
        shoreLog.warn(`agy: could not load the session it had for this thread (${error.message}); starting a new one`);
      }
    }
    if (thread !== undefined) this.#forget(path, turn.key, thread.sessionId);
    const opening = agyOpening(messages);
    turn.opened = await this.#connection.session(opening.history === "" ? spec : { ...spec, systemPrompt: `${spec.systemPrompt}\n\n${opening.history}` });
    shoreLog.info(`agy: started a new session with ${String(opening.earlier)} earlier messages in its system prompt`);
    return { opened: turn.opened, prompt: opening.prompt };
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
    this.#connection.tools.close(sessionId);
    if (turn.ours && turn.said !== undefined) {
      const hashes = [...turn.hashes, ...turn.said.map(agyMessageHash)];
      this.#save(path, { ...readAgyBook(path), [turn.key]: { sessionId, agent: turn.agent, count: hashes.length, chain: agyChain(hashes) } });
      return;
    }
    if (turn.ours && !turn.sent && turn.continued) return;
    this.#forget(path, turn.key, sessionId);
  }

  async generate(req: SidecarRequest, signal?: AbortSignal): Promise<GenerateResponse> {
    if (req.context?.call_type === "keepalive") throw new Error("agy holds each conversation itself, so it takes no keepalive ping: one would be a real turn in the conversation");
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
