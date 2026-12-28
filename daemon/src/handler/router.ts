import { coreRequests } from "../operations/requests.ts";
import { CharacterConfigError } from "../characters.ts";
import { MAIN_THREAD } from "../config/dirs.ts";
import { isTimeoutError } from "../llm/abort.ts";
import { ConversationRewritten } from "../engine/lifecycle.ts";
import type { WakeEnd } from "../engine/wake_standing.ts";
import { HALTED_MESSAGE } from "../halt.ts";
import { describeError, describeLlmError, toLlmError } from "../llm/errors.ts";
import { retryAfterHint } from "../llm/fallback.ts";
import type { ClientMessage, Command, ImageUpload } from "../protocol/client.ts";
import type { Error as ProtocolError, RequestOutcome, ServerMessage } from "../protocol/server.ts";
import type { ErrorCode } from "../protocol/types.ts";
import { sanitiseRid } from "../swp/admission.ts";
import { ArchivedThreadError, ImagesUnsupportedError, NoModelError } from "./setup.ts";
import { FullThreadError } from "./thread_room.ts";
import { CommandError } from "../commands/errors.ts";
import {
  isControlRoutedMessage,
  REQUEST_LIFECYCLE_CAPABILITY,
  type DirectSender,
  type ControlRoutedMessage,
  type RequestMeta,
  type RoutedMessage,
  type SessionRouter,
} from "../swp/session.ts";

const RID_BEARING: ReadonlySet<string> = new Set([
  "history",
  "command_output",
  "error",
  "stream_start",
  "stream_chunk",
  "stream_end",
  "phase",
  "tool_input",
  "tool_call",
  "tool_result",
  "send_image",
  "provider_fallback_warning",
  "provider_warning",
  "usage_warning",
  "plan_limit_warning",
]);

function generationErrorCode(error: unknown): ErrorCode {
  if (
    error instanceof NoModelError ||
    error instanceof CharacterConfigError ||
    error instanceof ImagesUnsupportedError ||
    error instanceof ArchivedThreadError ||
    error instanceof FullThreadError ||
    error instanceof CommandError
  ) {
    return error.code;
  }
  const llmError = toLlmError(error);
  if (isTimeoutError(error) || (llmError.kind === "stream_errored" && llmError.timeout === true)) {
    return "timeout";
  }
  if (
    llmError.kind === "http_status" ||
    llmError.kind === "provider" ||
    llmError.kind === "launch_failed" ||
    llmError.kind === "stream_errored"
  ) {
    return "provider_error";
  }
  return "internal_error";
}

export function withRid(msg: ServerMessage, rid: string | null): ServerMessage {
  if (rid === null || !RID_BEARING.has(msg.type)) return msg;
  return { ...msg, rid } as ServerMessage;
}

function cancelledStreamEnd(rid: string | null): ServerMessage {
  return withRid(
    {
      type: "stream_end",
      content: "",
      metadata: {
        tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0 },
        timing: { total_ms: 0, ttft_ms: 0 },
        model: "",
      },
      finish_reason: "cancelled",
      is_final: true,
    },
    rid,
  );
}

export interface HandlerRegistry {
  resolveCharacter(selected: string | null): { name: string } | { error: string };
  resolveThread?(character: string, selected: string | null): string | null;
}

export type RunGeneration = (params: GenerationParams) => Promise<void>;

export interface GenerationParams {
  readonly meta: RequestMeta;
  readonly body: EngineBody;
  readonly regen: boolean;
  readonly charName: string;
  readonly rid: string | null;
  readonly send: DirectSender;
  readonly signal: AbortSignal;
  readonly accepted?: () => Promise<void>;
}

export interface EngineBody {
  readonly rid: string | null;
  readonly text: string;
  readonly stream: boolean;
  readonly images: readonly string[];
  readonly image_data: readonly ImageUpload[];
  readonly absence_seconds?: number | null;
  readonly autonomous?: boolean;
  readonly regen?: RegenChoice;
}

export type RegenChoice =
  | { readonly kind: "reroll" | "another_take" }
  | { readonly kind: "with_reason"; readonly reason?: string; readonly tags: readonly string[] };

export interface FailureReports {
  reply(character: string, thread: string, why: string): void;
  wake(character: string, thread: string, why: string): void;
}

export interface MessageHandlerDeps {
  readonly router: SessionRouter;
  readonly registry: HandlerRegistry;
  readonly failures: FailureReports;
  readonly dispatchCommand: (
    cmd: Command,
    meta: RequestMeta,
    signal: AbortSignal,
  ) => Promise<ServerMessage>;
  readonly runGeneration: RunGeneration;
  readonly generationsChanged?: () => void;
  readonly now?: () => number;
  readonly commandChangesState?: (cmd: Command) => boolean;
  readonly commandOnlyReads?: (cmd: Command) => boolean;
  readonly halted?: () => boolean;
  readonly log?: {
    info?: (msg: string, fields?: Record<string, unknown>) => void;
    error?: (msg: string, fields?: Record<string, unknown>) => void;
  };
}

export { sanitiseRid } from "../swp/admission.ts";

const FAILED_AT_WORK: ReadonlySet<ErrorCode> = new Set<ErrorCode>(["provider_error", "timeout", "internal_error"]);

const UNQUEUED_COMMANDS: ReadonlySet<string> = new Set(["compact", "halt"]);

const SLOW_INDEPENDENT_COMMANDS: ReadonlySet<string> = new Set([
  "refresh_provider_models",
  "refresh_all_provider_models",
  "test_credential",
  "keepalive_ping_now",
  "run_tool",
]);

const REPLAYED: ReadonlySet<string> = new Set([
  "stream_start",
  "stream_chunk",
  "stream_end",
  "tool_input",
  "tool_call",
  "tool_result",
]);

interface Viewer {
  readonly character: string | null;
  readonly thread: string | null;
}

export interface GenerationView {
  readonly character: string;
  readonly thread: string | null;
  readonly startedAt: number;
  readonly wake?: true;
}

const WAKE_SESSION = -1;

interface ActiveGeneration extends GenerationView {
  readonly scope: string;
  readonly abort: () => void;
  readonly rid: string | null;
  readonly viewers: Map<number, Viewer>;
  readonly replay: ServerMessage[];
  readonly send: DirectSender;
  finished: boolean;
  outcome?: "cancelled" | "superseded";
  ended?: { failure?: ProtocolError };
  cutOff?: string;
}

interface ActiveCommand {
  readonly name: string;
  readonly controller: AbortController;
  readonly sessionId: number;
  readonly scope: string;
  readonly changesState: boolean;
  readonly outlivesStop: boolean;
}

function recordReplay(generation: ActiveGeneration, msg: ServerMessage): void {
  if (generation.finished || !REPLAYED.has(msg.type)) return;
  const last = generation.replay.at(-1);
  if (msg.type === "stream_end" && msg.is_final) generation.finished = true;
  else if (msg.type === "stream_chunk" && last?.type === "stream_chunk" && last.content_type === msg.content_type) {
    generation.replay[generation.replay.length - 1] = { ...last, text: last.text + msg.text };
  } else if (msg.type === "tool_input" && last?.type === "tool_input" && last.tool_id === msg.tool_id) {
    generation.replay[generation.replay.length - 1] = { ...last, text: last.text + msg.text };
  } else {
    if (msg.type === "tool_call") {
      const written = generation.replay.findIndex((frame) => frame.type === "tool_input" && frame.tool_id === msg.tool_id);
      if (written >= 0) generation.replay.splice(written, 1);
    }
    generation.replay.push(msg);
  }
}

export class MessageHandler {
  readonly #deps: MessageHandlerDeps;
  readonly #generations = new Map<string, ActiveGeneration>();
  readonly #queues = new Map<number, Promise<void>>();
  readonly #commands = new Set<ActiveCommand>();
  #closed = false;
  readonly #unobserveMoves: () => void;

  constructor(deps: MessageHandlerDeps) {
    this.#deps = deps;
    this.#unobserveMoves = deps.router.observeMoves((sessionId) => { this.#join(sessionId); });
  }

  get generationCount(): number {
    return this.#generations.size;
  }

  get queuedSessionCount(): number {
    return this.#queues.size;
  }

  get commandCount(): number {
    return this.#commands.size;
  }

  activeGenerations(): GenerationView[] {
    return [...this.#generations.values()].map(({ character, thread, startedAt, wake }) => ({ character, thread, startedAt, ...(wake === true ? { wake } : {}) }));
  }

  close(): void {
    this.#closed = true;
    this.#unobserveMoves();
  }

  async run(routes: AsyncIterable<RoutedMessage>): Promise<void> {
    this.#deps.log?.info?.("message handler started");
    for await (const routed of routes) {
      this.enqueueRouted(routed);
    }
    await this.drain();
    this.#deps.log?.info?.("message handler shutting down (route stream closed)");
  }

  enqueueRouted(routed: RoutedMessage): void {
    if (isControlRoutedMessage(routed)) {
      this.#track(this.#guard(this.handleControl(routed)));
      return;
    }

    const sessionId = routed.meta.session.sessionId;
    const command = routed.kind === "command" ? this.#registerCommand(routed.cmd, routed.meta) : undefined;
    const tail = routed.kind === "command" && this.#overtakes(routed.cmd, routed.meta) ? Promise.resolve() : this.#queues.get(sessionId) ?? Promise.resolve();
    const settled = this.#guard(
      tail.then(async () => {
        if (routed.kind === "command") { await this.#runCommand(routed.cmd, routed.meta, command); return; }
        await this.handleRouted(routed);
      }),
    );

    this.#track(settled);
    if (routed.kind === "command" && this.#overtakes(routed.cmd, routed.meta)) return;
    this.#queues.set(sessionId, settled);
    void settled.then(() => {
      if (this.#queues.get(sessionId) === settled) this.#queues.delete(sessionId);
    });
  }

  #overtakes(cmd: Command, meta: RequestMeta): boolean {
    if (UNQUEUED_COMMANDS.has(cmd.name)) return true;
    if (!meta.session.capabilities.includes(REQUEST_LIFECYCLE_CAPABILITY)) return false;
    return SLOW_INDEPENDENT_COMMANDS.has(cmd.name) || this.#deps.commandOnlyReads?.(cmd) === true;
  }

  async handleRouted(routed: RoutedMessage): Promise<void> {
    switch (routed.kind) {
      case "command":
        await this.#runCommand(routed.cmd, routed.meta);
        return;
      case "engine":
        await this.handleEngine(routed.msg, routed.meta);
        return;
      case "session_connected":
      case "session_disconnected": {
        await this.handleControl(routed);
      }
    }
  }

  #scope(character: string | null, thread: string | null): string {
    const resolved = this.#deps.registry.resolveCharacter(character);
    if (!("name" in resolved)) return JSON.stringify([null, thread]);
    return JSON.stringify([resolved.name, this.#deps.registry.resolveThread?.(resolved.name, thread) ?? thread]);
  }

  #sessionScope(sessionId: number): string {
    return this.#scope(this.#deps.router.characterFor(sessionId), this.#deps.router.threadFor(sessionId));
  }

  #viewer(sessionId: number): Viewer {
    return { character: this.#deps.router.characterFor(sessionId), thread: this.#deps.router.threadFor(sessionId) };
  }

  #join(sessionId: number): void {
    for (const generation of this.#generations.values()) generation.viewers.delete(sessionId);
    const send = this.#deps.router.senderFor(sessionId);
    if (send === undefined) return;
    const scope = this.#sessionScope(sessionId);
    const generation = this.#generations.get(scope);
    if (generation === undefined || generation.finished) return;
    generation.viewers.set(sessionId, this.#viewer(sessionId));
    const catchUp: DirectSender = (frame) => send(frame, true);
    for (const frame of generation.replay) void this.#deliver(catchUp, frame, sessionId);
  }

  async #deliver(send: DirectSender, msg: ServerMessage, sessionId: number): Promise<void> {
    try {
      await send(msg);
    } catch (error) {
      this.#deps.log?.error?.("failed to deliver stream frame", {
        session_id: sessionId,
        frame_type: msg.type,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  #registerCommand(cmd: Command, meta: RequestMeta): ActiveCommand {
    const command: ActiveCommand = {
      name: cmd.name,
      controller: new AbortController(),
      sessionId: meta.session.sessionId,
      scope: this.#scope(meta.session.selectedCharacter, meta.session.selectedThread),
      changesState: this.#deps.commandChangesState?.(cmd) ?? true,
      outlivesStop: UNQUEUED_COMMANDS.has(cmd.name) && meta.session.capabilities.includes(REQUEST_LIFECYCLE_CAPABILITY),
    };
    this.#commands.add(command);
    return command;
  }

  async #runCommand(cmd: Command, meta: RequestMeta, command = this.#registerCommand(cmd, meta)): Promise<void> {
    const sessionId = meta.session.sessionId;
    const controller = command.controller;
    const before = this.#sessionScope(sessionId);
    let outcome: RequestOutcome = "completed";
    let failure: ProtocolError | undefined;

    try {
      controller.signal.throwIfAborted();
      const result = await this.#deps.dispatchCommand(cmd, meta, controller.signal);
      if (result.type === "error") { outcome = "failed"; failure = result; }
      this.#deps.router.reportRequest(sessionId, result);
      await this.#deps.router.sendToSession(sessionId, result);
      if (!this.#overtakes(cmd, meta) && this.#deps.router.has(sessionId) && this.#sessionScope(sessionId) !== before) this.#join(sessionId);
    } catch (error) {
      outcome = controller.signal.aborted ? "cancelled" : "failed";
      failure = { code: "internal_error", message: describeError(error) };
      if (!controller.signal.aborted) throw error;
      if (!meta.session.capabilities.includes(REQUEST_LIFECYCLE_CAPABILITY)) {
        await this.#deps.router.sendToSession(sessionId, withRid({ type: "error", code: "invalid_request", message: "Command cancelled before completion" }, meta.rid));
      }
    } finally {
      this.#commands.delete(command);
      await this.#finishRequest(meta, meta.rid, outcome, failure);
    }
  }

  async #finishRequest(meta: RequestMeta, rid: string | null, outcome: RequestOutcome, error?: ProtocolError): Promise<void> {
    if (rid === null) return;
    const finished: ServerMessage = { type: "request_finished", rid, outcome, ...(error === undefined ? {} : { error }) };
    this.#deps.router.reportRequest(meta.session.sessionId, finished);
    if (!this.#lifecycle(meta)) return;
    await this.#deps.router.sendToSession(meta.session.sessionId, finished);
  }

  async #acceptRequest(meta: RequestMeta, rid: string | null): Promise<void> {
    if (rid === null) return;
    const accepted: ServerMessage = { type: "request_accepted", rid };
    this.#deps.router.reportRequest(meta.session.sessionId, accepted);
    const send = this.#lifecycle(meta) ? this.#deps.router.senderFor(meta.session.sessionId) : undefined;
    if (send !== undefined) await this.#deliver(send, accepted, meta.session.sessionId);
  }

  #lifecycle(meta: RequestMeta): boolean {
    return this.#deps.router.has(meta.session.sessionId) && meta.session.capabilities.includes(REQUEST_LIFECYCLE_CAPABILITY);
  }

  async handleControl(routed: ControlRoutedMessage): Promise<void> {
    if (routed.kind === "engine") await this.#cancel(routed.meta.session.sessionId, routed.meta.rid);
    else if (routed.kind === "session_connected") this.#join(routed.sessionId);
    else {
      this.#abortCommands(
        (command) => command.sessionId === routed.sessionId && !command.changesState,
        "Client disconnected",
      );
      this.#queues.delete(routed.sessionId);
    }
  }

  async #cancel(sessionId: number, rid: string | null): Promise<void> {
    const scope = this.#sessionScope(sessionId);
    this.#abortCommands(
      (command) => (command.sessionId === sessionId && !command.outlivesStop) ||
        (command.changesState && !command.outlivesStop && command.scope === scope && !this.#deps.router.has(command.sessionId)),
      "User requested cancellation",
    );
    await this.cancelGeneration(sessionId, rid, "user cancelled");
  }

  #abortCommands(selected: (command: ActiveCommand) => boolean, reason: string): void {
    for (const command of [...this.#commands].filter(selected)) {
      this.#deps.log?.info?.("cancelling command", { command: command.name, session: command.sessionId, reason });
      command.controller.abort(new DOMException(reason, "AbortError"));
    }
  }

  #guard(work: Promise<void>): Promise<void> {
    return work.catch((error: unknown) => {
      this.#deps.log?.error?.("error handling routed message", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  #track(work: Promise<void>): void {
    this.#inFlight.add(work);
    void work.then(() => this.#inFlight.delete(work));
  }

  async handleEngine(msg: ClientMessage, meta: RequestMeta): Promise<void> {
    if (msg.type === "hello" || msg.type === "command") return;
    const plan = coreRequests[msg.type].invoke(msg);
    if (plan.kind === "cancel") {
      await this.#cancel(meta.session.sessionId, meta.rid);
      return;
    }

    if (this.#deps.halted?.() === true) {
      await this.#deps.router.sendToSession(
        meta.session.sessionId,
        withRid({ type: "error", code: "invalid_request", message: HALTED_MESSAGE }, meta.rid),
      );
      await this.#finishRequest(meta, meta.rid, "failed", { code: "invalid_request", message: HALTED_MESSAGE });
      return;
    }

    const resolved = this.#deps.registry.resolveCharacter(meta.session.selectedCharacter);
    if ("error" in resolved) {
      await this.#deps.router.sendToSession(
        meta.session.sessionId,
        withRid(
          { type: "error", code: "invalid_request", message: resolved.error },
          meta.rid,
        ),
      );
      await this.#finishRequest(meta, meta.rid, "failed", { code: "invalid_request", message: resolved.error });
      return;
    }

    if (this.#closed) {
      const message = "The daemon is shutting down. Send this again once it has restarted.";
      await this.#deps.router.sendToSession(
        meta.session.sessionId,
        withRid({ type: "error", code: "busy", message }, meta.rid),
      );
      await this.#finishRequest(meta, meta.rid, "failed", { code: "busy", message });
      return;
    }

    await this.launchGeneration(meta, plan.body, plan.regen, resolved.name);
  }

  async startWake(character: string, thread: string, text: string, limitMs: number, again = false): Promise<WakeEnd> {
    if (again && this.#generations.has(this.#scope(character, thread))) return { kind: "failed", problem: "a reply was already being written there" };
    const meta: RequestMeta = {
      session: {
        clientId: WAKE_SESSION,
        sessionId: WAKE_SESSION,
        clientType: "wake",
        clientName: "wake",
        capabilities: [],
        selectedCharacter: character,
        selectedThread: thread,
      },
      rid: null,
      kind: "message",
    };
    const body: EngineBody = { rid: null, text, stream: true, images: [], image_data: [], autonomous: true };
    const { running, generation } = await this.#launch(meta, body, false, character, again ? "again" : "first");
    const timer = setTimeout(generation.abort, limitMs);
    try {
      await running;
    } finally {
      clearTimeout(timer);
    }
    const { ended, cutOff, outcome } = generation;
    if (ended?.failure !== undefined) return { kind: "failed", problem: ended.failure.message };
    if (ended !== undefined) return { kind: "over" };
    if (cutOff !== undefined) return { kind: "failed", problem: cutOff };
    return { kind: outcome === undefined ? "out_of_time" : "over" };
  }

  async launchGeneration(
    meta: RequestMeta,
    body: EngineBody,
    regen: boolean,
    charName: string,
  ): Promise<void> {
    await this.#launch(meta, body, regen, charName);
  }

  async #launch(
    meta: RequestMeta,
    body: EngineBody,
    regen: boolean,
    charName: string,
    wake?: "first" | "again",
  ): Promise<{ running: Promise<void>; generation: ActiveGeneration }> {
    const issuer = meta.session.sessionId;
    const rid = sanitiseRid(body.rid);
    const scope = this.#scope(charName, meta.session.selectedThread);
    const thread = this.#deps.registry.resolveThread?.(charName, meta.session.selectedThread) ?? meta.session.selectedThread;

    const previous = this.#generations.get(scope);
    if (previous !== undefined) {
      this.#deps.log?.info?.("aborting previous generation (superseded by new request)");
      this.#generations.delete(scope);
      previous.outcome = "superseded";
      previous.abort();
      if (previous.rid !== null) await previous.send(cancelledStreamEnd(previous.rid));
    }

    const viewers = new Map<number, Viewer>();
    for (const [sessionId] of this.#deps.router.sessions()) {
      if (this.#sessionScope(sessionId) === scope) viewers.set(sessionId, this.#viewer(sessionId));
    }

    const controller = new AbortController();
    const generation: ActiveGeneration = {
      scope,
      character: charName,
      thread,
      startedAt: (this.#deps.now ?? Date.now)(),
      ...(wake === undefined ? {} : { wake: true as const }),
      abort: () => controller.abort(),
      rid,
      viewers,
      replay: [],
      finished: false,
      send: async (msg) => {
        recordReplay(generation, msg);
        let issuerDelivery: Promise<void> | undefined;
        for (const [sessionId, viewer] of generation.viewers) {
          const target = this.#deps.router.senderFor(sessionId);
          const current = this.#viewer(sessionId);
          if (target === undefined || current.character !== viewer.character || current.thread !== viewer.thread) {
            generation.viewers.delete(sessionId);
            continue;
          }
          if (sessionId !== issuer) {
            void this.#deliver(target, msg, sessionId);
            continue;
          }
          if (!body.stream && (msg.type === "stream_chunk" || msg.type === "tool_input" || (msg.type === "stream_start" && !msg.regen))) continue;
          issuerDelivery = target(msg);
        }
        await issuerDelivery;
      },
    };
    this.#generations.set(scope, generation);
    this.#deps.generationsChanged?.();
    const send = generation.send;

    let taken = false;
    const params: GenerationParams = {
      meta,
      body,
      regen,
      charName,
      rid,
      send,
      signal: controller.signal,
      accepted: async () => {
        taken = true;
        await this.#acceptRequest(meta, rid);
      },
    };

    let failure: ProtocolError | undefined;
    const running = (async () => {
      try {
        await this.#deps.runGeneration(params);
        if (!controller.signal.aborted) generation.ended = {};
      } catch (error) {
        if (controller.signal.aborted) return;
        const message = describeError(error);
        const deliver = async (frame: ServerMessage): Promise<void> => {
          try {
            await send(frame);
          } catch (sendError) {
            this.#deps.log?.error?.("failed to deliver how a generation ended", {
              error: sendError instanceof Error ? sendError.message : String(sendError),
            });
          }
        };
        if (error instanceof ConversationRewritten) {
          generation.outcome = "cancelled";
          generation.cutOff = describeLlmError(toLlmError(error));
          await deliver(cancelledStreamEnd(rid));
          return;
        }
        const retryAfterMs = retryAfterHint(error);
        const code = generationErrorCode(error);
        failure = {
          code, message,
          ...(retryAfterMs === undefined ? {} : { retry_after_ms: retryAfterMs }),
        };
        generation.ended = { failure };
        this.#deps.log?.error?.("error processing engine message", { error: message });
        await deliver(withRid({
          type: "error",
          code,
          message,
          ...(retryAfterMs === undefined ? {} : { retry_after_ms: retryAfterMs }),
        }, rid));
        const place = thread ?? MAIN_THREAD;
        const cutOff = toLlmError(error).kind === "aborted";
        if (wake === "first") this.#deps.failures.wake(charName, place, message);
        else if (wake === undefined && !cutOff && (taken || FAILED_AT_WORK.has(code))) this.#deps.failures.reply(charName, place, message);
      } finally {
        if (this.#generations.get(scope) === generation) {
          this.#generations.delete(scope);
          this.#deps.generationsChanged?.();
        }
        await this.#finishRequest(meta, rid, generation.outcome ?? (failure === undefined ? "completed" : "failed"), failure);
      }
    })();

    const guarded = this.#guard(running);
    this.#track(guarded);
    return { running: guarded, generation };
  }

  async cancelGeneration(
    sessionId: number,
    rid: string | null,
    reason: string,
  ): Promise<void> {
    const scope = this.#sessionScope(sessionId);
    const generation = this.#generations.get(scope);
    if (generation === undefined) return;
    this.#deps.log?.info?.("cancelling active generation", { reason });
    this.#generations.delete(scope);
    this.#deps.generationsChanged?.();
    generation.outcome = "cancelled";
    generation.abort();
    const correlations = new Set([generation.rid]);
    if (rid !== null) correlations.add(rid);
    if (correlations.size > 1) correlations.delete(null);
    for (const correlation of correlations) {
      const frame = cancelledStreamEnd(correlation);
      await generation.send(frame);
      if (!generation.viewers.has(sessionId)) await this.#deps.router.sendToSession(sessionId, frame);
    }
  }

  async cancelAllGenerations(reason: string): Promise<void> {
    const all = [...this.#generations.values()];
    this.#generations.clear();
    if (all.length > 0) this.#deps.generationsChanged?.();
    await Promise.all(all.map(async (generation) => {
      this.#deps.log?.info?.("cancelling active generation", { reason, character: generation.character });
      generation.outcome = "cancelled";
      generation.cutOff = reason;
      generation.abort();
      await generation.send(cancelledStreamEnd(generation.rid));
    }));
  }

  async drain(): Promise<void> {
    while (this.#inFlight.size > 0) {
      await Promise.allSettled(this.#inFlight);
    }
  }

  readonly #inFlight = new Set<Promise<void>>();
}
