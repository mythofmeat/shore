import type { Command } from "../protocol/client.ts";
import type { OperationDescriptor } from "../protocol/operations.ts";
import type { ServerMessage } from "../protocol/server.ts";
import type { LoadedConfig } from "../config/loader.ts";
import { configView, savedModelForCharacter } from "../config/preferences.ts";
import { findEffectiveModel } from "../config/effective_catalog.ts";
import type { ConversationEngine } from "../engine/conversation.ts";
import { CharacterConfigError, CharacterError } from "../characters.ts";
import {
  commandFrame,
  isCharacterless,
  runCharacterlessCommand,
  runCommand,
  type CommandDeps,
  type CommandSession,
} from "../commands/dispatch.ts";
import { internalError, invalidRequest } from "../commands/errors.ts";
import type { ConfigRuntime } from "../commands/config.ts";
import { runRegisteredOperation, isRegisteredOperation, commandOperations, commandCatalogue } from "../commands/registry.ts";
import { operationPolicy } from "../operations/policy.ts";
import { HALTED_MESSAGE, type Halt } from "../halt.ts";
import { parseOperationInput, parseOperationResult } from "../operations/contracts.ts";
import { projectModelOf, threadChoice, type ThreadRecord } from "../engine/threads.ts";
import { readProjects } from "../engine/projects.ts";
import { afterConfigurationCommand, afterCommand, type DispatchRuntime } from "./command_dispatch.ts";
import type { HandshakeProvider } from "../swp/handshake.ts";
import type { SessionRouter } from "../swp/session.ts";
import type { FrameSink } from "../llm/stream.ts";
import { sessionOwner, type RequestMeta } from "../swp/session.ts";

export interface CommandRegistry {
  resolveCharacter(selected: string | undefined): string;
  getOrCreate(name: string, thread?: string): Promise<ConversationEngine>;
  effectiveConfig(name: string): LoadedConfig;
  listThreads(name: string): readonly ThreadRecord[];
}

export interface CommandPathDeps {
  registry: CommandRegistry;
  globalConfig(): LoadedConfig;
  configPath: string;
  dataDir: string;
  halt?: Pick<Halt, "halted">;
  commands: CommandDeps;
  runtime: ConfigRuntime;
  dispatchRuntime: DispatchRuntime;
  router: SessionRouter;
  handshake: HandshakeProvider;
  env?: NodeJS.ProcessEnv;
}

let descriptors: ReadonlyMap<string, OperationDescriptor> | undefined;

export function commandCallsProvider(cmd: Command): boolean {
  descriptors ??= new Map(commandCatalogue().map((operation) => [operation.name, operation]));
  const descriptor = descriptors.get(cmd.name);
  if (descriptor === undefined) return false;
  const input = typeof cmd.args === "object" && cmd.args !== null && !Array.isArray(cmd.args) ? cmd.args as Record<string, unknown> : {};
  return operationPolicy(descriptor, input).effects.includes("provider_call");
}

export function makeDispatchCommand(
  deps: CommandPathDeps,
): (cmd: Command, meta: RequestMeta, signal: AbortSignal) => Promise<ServerMessage> {
  return (cmd, meta, signal) => dispatchCommand(deps, cmd, meta, signal);
}

export async function dispatchCommand(
  originalDeps: CommandPathDeps,
  cmd: Command,
  meta: RequestMeta,
  signal: AbortSignal = new AbortController().signal,
): Promise<ServerMessage> {
  const archive = originalDeps.commands.archive;
  const deps = archive === undefined ? originalDeps : {
    ...originalDeps, commands: { ...originalDeps.commands, archive: {
      ...archive, owner: sessionOwner(meta.session), ...(meta.session.archiveLimits === undefined ? {} : { limits: meta.session.archiveLimits }),
    } },
  };
  const sessionId = meta.session.sessionId;
  const selected = meta.session.selectedCharacter ?? undefined;
  const rid = meta.rid ?? undefined;

  if (isRegisteredOperation(cmd.name)) {
    try {
      parseOperationInput(cmd.name, cmd.args);
    } catch (error) {
      return frameWithRid(commandFrame(cmd.name, { err: error }), rid);
    }
  }

  if (deps.halt?.halted === true && commandCallsProvider(cmd)) {
    return frameWithRid(commandFrame(cmd.name, { err: invalidRequest(HALTED_MESSAGE) }), rid);
  }

  if (isCharacterless(cmd.name) && !(cmd.name === "list_models" && selected !== undefined)) {
    return characterlessCommand(deps, cmd, sessionId, selected, rid, signal);
  }
  if (cmd.name === "switch_character") {
    return await switchCharacterCommand(deps, cmd, sessionId, rid, selected);
  }

  let character: string;
  const optionalCharacter = isRegisteredOperation(cmd.name) && commandOperations[cmd.name].presentation.scope === "optional_character";
  try {
    character = deps.registry.resolveCharacter(selected);
  } catch (e) {
    if (optionalCharacter && (selected === undefined || meta.session.clientType === "web")) return characterlessCommand(deps, cmd, sessionId, selected, rid, signal);
    const message = e instanceof CharacterError ? e.message : String(e);
    return frameWithRid(commandFrame(cmd.name, { err: invalidRequest(message) }), rid);
  }

  let config: LoadedConfig;
  let engine: ConversationEngine;
  try {
    config = deps.registry.effectiveConfig(character);
    const thread = liveThread(deps.registry, character, meta.session.selectedThread);
    engine = await deps.registry.getOrCreate(character, thread);
  } catch (e) {
    if (optionalCharacter) return characterlessCommand(deps, cmd, sessionId, selected, rid, signal);
    const message = e instanceof Error ? e.message : String(e);
    return frameWithRid(commandFrame(cmd.name, { err: e instanceof CharacterConfigError ? invalidRequest(message) : internalError(message) }), rid);
  }

  const session = characterSession(deps, character, config, sessionId, rid, signal, engine.thread);

  let frame: ServerMessage;
  try {
    const data = await runCommand(engine, session, deps.commands, cmd);
    const annotated = await afterCommand(cmd.name, cmd.args, data, {
      character,
      config: session.config,
      sessionId,
      rid,
      runtime: deps.dispatchRuntime,
      router: deps.router,
      handshake: deps.handshake,
    });
    frame = commandFrame(cmd.name, { ok: isRegisteredOperation(cmd.name) ? parseOperationResult(cmd.name, annotated) : annotated });
  } catch (e) {
    frame = commandFrame(cmd.name, { err: e });
  }

  return frameWithRid(frame, rid);
}

export function liveThread(
  registry: Pick<CommandRegistry, "listThreads">,
  character: string,
  selected: string | null,
): string | undefined {
  return registry.listThreads(character).find((t) => t.id === selected)?.id;
}

async function switchCharacterCommand(
  deps: CommandPathDeps,
  cmd: Command,
  sessionId: number,
  rid: string | undefined,
  pinned: string | undefined,
): Promise<ServerMessage> {
  const globalConfig = deps.globalConfig();

  let frame: ServerMessage;
  try {
    const data = await runRegisteredOperation("switch_character", {
      session: {
        config: globalConfig,
        configPath: deps.configPath,
        dataDir: deps.dataDir,
        characterName: pinned,
        activeModel: undefined,
        runtime: deps.runtime,
      },
      deps: deps.commands,
    }, cmd.args);
    const annotated = await afterCommand(cmd.name, cmd.args, data, {
      character: data.character,
      config: deps.registry.effectiveConfig(data.character),
      sessionId,
      rid,
      runtime: deps.dispatchRuntime,
      router: deps.router,
      handshake: deps.handshake,
    });
    frame = commandFrame(cmd.name, { ok: parseOperationResult("switch_character", annotated) });
  } catch (e) {
    frame = commandFrame(cmd.name, { err: e });
  }

  return frameWithRid(frame, rid);
}

async function characterlessCommand(
  deps: CommandPathDeps,
  cmd: Command,
  sessionId: number,
  selected: string | undefined,
  rid: string | undefined,
  signal: AbortSignal,
): Promise<ServerMessage> {
  const session: CommandSession = {
    config: deps.globalConfig(),
    configPath: deps.configPath,
    dataDir: deps.dataDir,
    characterName: undefined,
    activeModel: undefined,
    runtime: deps.runtime,
    signal,
    ...(deps.env === undefined ? {} : { env: deps.env }),
  };

  let frame: ServerMessage;
  try {
    const data = await runCharacterlessCommand(session, deps.commands, cmd);
    const annotated = await afterConfigurationCommand(cmd.name, cmd.args, data, { config: session.config, runtime: deps.dispatchRuntime });
    frame = commandFrame(cmd.name, { ok: isRegisteredOperation(cmd.name) ? parseOperationResult(cmd.name, annotated) : annotated });
  } catch (e) {
    frame = commandFrame(cmd.name, { err: e });
  }

  return frameWithRid(frame, rid);
}

function characterSession(
  deps: CommandPathDeps,
  character: string,
  config: LoadedConfig,
  sessionId: number,
  rid: string | undefined,
  signal: AbortSignal,
  thread: string,
): CommandSession {
  const saved = savedModelForCharacter(
    configView(config),
    character,
    (view, cacheDir, name, includeHidden) =>
      findEffectiveModel(view, cacheDir, name, includeHidden),
  );

  const record = deps.registry.listThreads(character).find((each) => each.id === thread);
  const threadModel = record?.chat_model;
  const { projects } = readProjects(deps.dataDir, character);
  const projectModel = projectModelOf(record, projects);
  const threadEffort = threadChoice(record, projects).effort;

  return {
    config,
    configPath: deps.configPath,
    dataDir: deps.dataDir,
    characterName: character,
    activeModel: saved?.qualifiedName,
    thread,
    ...(threadModel === undefined ? {} : { threadModel }),
    ...(projectModel === undefined ? {} : { projectModel }),
    ...(threadEffort === undefined ? {} : { threadEffort }),
    runtime: deps.runtime,
    signal,
    ...(deps.env === undefined ? {} : { env: deps.env }),
    emit: sessionEmitter(deps.router, sessionId, rid),
  };
}

export function sessionEmitter(
  router: Pick<SessionRouter, "sendToSession">,
  sessionId: number,
  rid: string | undefined,
): FrameSink {
  return (msg) => {
    void router.sendToSession(sessionId, frameWithRid(msg, rid));
  };
}

function frameWithRid(frame: ServerMessage, rid: string | undefined): ServerMessage {
  if (rid === undefined) return frame;
  switch (frame.type) {
    case "command_output":
    case "error":
    case "stream_start":
    case "stream_chunk":
    case "stream_end":
    case "phase":
    case "tool_input":
    case "tool_call":
    case "tool_result":
    case "send_image":
      return { ...frame, rid };
    default:
      return frame;
  }
}
