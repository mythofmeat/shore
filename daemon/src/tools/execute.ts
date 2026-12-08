import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { BASH_ARGS, bashEnvironment, withPromptChanges, type BashResult } from "./bash.ts";
import { CharacterWorkspace } from "./character_workspace.ts";
import { formatToolOutput } from "./output.ts";
import { shoreLog } from "../log.ts";
import {
  DEFAULT_IMAGE_LIMITS,
  fullResolution,
  ORIGINAL_IMAGE_SETTINGS,
  reduceImage,
  type ImageLimits,
  type ReducedImage,
} from "../llm/prepare_images.ts";
import { resolveImageBlock } from "../llm/images.ts";
import { imageSettingsWithin, type ImageSettings } from "../llm/image_settings.ts";
import { defaultImagesConfig, imageSettingsFor, TOOLS_NOW_IN_THE_SHELL } from "../config/app.ts";
import { keepCachedImage, noteCachedImages, toolImageCacheDir } from "../storage/image_cache.ts";
import { insideWorkspace } from "../storage/image_locations.ts";

import { deriveContentFromBlocks } from "../engine/message_store.ts";
import type { ContentBlock, ImageRef, Message, Role } from "../engine/types.ts";
import { sha256Hex } from "../engine/picture_files.ts";
import type { ToolUseEvent } from "../engine/tool_loop.ts";
import type { ServerMessage } from "../protocol/server.ts";
import {
  dispatchWithinDeadline,
  imageBytesCeiling,
  mediaFilesCeiling,
  openShell,
  inlineImageBytesFor,
  resultCharsFor,
  resultMeasure,
  timeoutFor,
  windowToolResult,
  writesWorkspace,
  type ToolContext,
  type ToolLimitsView,
  type ToolResultWindow,
} from "./dispatch.ts";
import {
  MAX_INLINE_TOOL_IMAGES,
  previewNote,
  reductionNote,
  toolMediaOf,
  type ToolMediaFile,
  type ToolMediaItem,
  type ToolResultPayload,
} from "./media.ts";
import { schemaViolation, type ToolSchemas } from "./validate.ts";
import { toolResultText } from "../llm/types.ts";
import { base64Bytes } from "../util/base64.ts";
import { errorText } from "./errors.ts";
import { listSome } from "./media.ts";
import type { Texts } from "../texts/texts.ts";

export interface ToolExecution {
  sendDirect: (message: ServerMessage) => void;
  ctx: ToolContext;
  limits: ToolLimitsView;
  imageLimits?: ImageLimits | undefined;
  rid?: string;
  now: () => string;
  newMessageId: () => string;
  monotonicMs?: () => number;
  schemas?: ToolSchemas;
  onRecordTurn?: (message: Message) => void | Promise<void>;
}

export interface ToolRun {
  block: ContentBlock;
  output: string;
  raw: string;
  isError: boolean;
  rejected: boolean;
  durationMs: number;
  window?: ToolResultWindow;
  pictures: ImageRef[];
}

export async function runToolUse(
  toolUse: ToolUseEvent,
  exec: ToolExecution,
): Promise<ToolRun> {
  exec.sendDirect({
    type: "tool_call",
    ...(exec.rid !== undefined ? { rid: exec.rid } : {}),
    tool_id: toolUse.id,
    tool_name: toolUse.name,
    input: toolUse.input,
  });

  const clock = exec.monotonicMs ?? Date.now;
  const startedAt = clock();

  const rejection = argumentRejection(exec.ctx.texts, toolUse, exec.schemas);
  if (rejection !== undefined) {
    shoreLog.warn(`shore: rejected a ${toolUse.name} call — ${rejection}`);
    const rejectedMs = clock() - startedAt;
    emitToolResult(exec, toolUse, rejection, true);
    return {
      block: { type: "tool_result", tool_use_id: toolUse.id, content: rejection, is_error: true },
      output: rejection,
      raw: rejection,
      isError: true,
      rejected: true,
      durationMs: rejectedMs,
      pictures: [],
    };
  }

  const maxResultChars = resultCharsFor(exec.limits, toolUse.name);
  const measure = resultMeasure();
  const mediaFiles = mediaFilesCeiling();
  let rawOutput: string;
  let isError: boolean;
  let payload: ToolResultPayload | undefined;
  try {
    const dispatch = async () => await dispatchWithinDeadline(
      toolUse.name,
      toolUse.input,
      { ...exec.ctx, maxResultChars, resultMeasure: measure, maxInlineImageBytes: inlineImageBytesFor(exec.limits, toolUse.name), ...(mediaFiles === undefined ? {} : { mediaFileBytes: mediaFiles.maxBytes }) },
      timeoutFor(exec.limits, toolUse.name),
    );
    const record = exec.ctx.recordWorkspaceWrite;
    const value = record !== undefined && writesWorkspace(toolUse.name) ? await record(dispatch) : await dispatch();
    payload = toolMediaOf(value);
    const okValue = payload === undefined ? value : payload.value;
    rawOutput = joinLines([formatToolOutput(exec.ctx.texts, toolUse.name, okValue), ...(payload?.extra ?? [])]);
    isError = toolUse.name === "bash" && (okValue as BashResult).exit_code !== 0;
  } catch (e) {
    rawOutput = errorText(exec.ctx.texts, e);
    isError = true;
  }
  const dispatchMs = clock() - startedAt;

  const windowed = windowToolResult(exec.ctx.texts, rawOutput, maxResultChars, measure);
  const attached = await attachToolMedia(payload, exec, toolUse);
  const saved = mediaFiles === undefined ? { notes: [], failed: false } : await saveMediaFiles(payload?.files ?? [], exec.ctx.texts, mediaFiles.folder);
  isError ||= attached.failed || saved.failed;
  const content = toolResultContent(windowed, [...(payload?.notes ?? []), ...attached.notes, ...saved.notes], attached.placed);
  const output = toolResultText(content);

  emitToolResult(exec, toolUse, output, isError, attached.images);

  return {
    block: {
      type: "tool_result",
      tool_use_id: toolUse.id,
      content,
      is_error: isError,
    },
    output,
    raw: rawOutput,
    isError,
    rejected: false,
    durationMs: dispatchMs,
    window: windowed,
    pictures: attached.shown,
  };
}

const EXTENSION_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

interface Preview {
  block: ContentBlock;
  note: string;
  bytes: number;
}

interface PlacedImage {
  block: ContentBlock;
  notes: string[];
  at?: number;
  preview?: Preview;
}

interface AttachedMedia {
  placed: PlacedImage[];
  images: ImageRef[];
  shown: ImageRef[];
  notes: string[];
  failed: boolean;
}

function joinLines(parts: readonly string[]): string {
  return parts.filter((p) => p !== "").join("\n");
}

function toolResultContent(windowed: ToolResultWindow, notes: string[], placed: PlacedImage[]): string | ContentBlock[] {
  if (placed.length === 0) return joinLines([windowed.output, ...notes]);
  const fits = (at: number | undefined): at is number => !windowed.truncated && at !== undefined && at <= windowed.output.length;
  const inline = placed.flatMap((image) => fits(image.at) ? [{ image, at: image.at }] : []).toSorted((a, b) => a.at - b.at);
  const content: ContentBlock[] = [];
  let text: string[] = [];
  const show = (image: PlacedImage) => {
    const caption = joinLines([...text, ...image.notes]);
    if (caption !== "") content.push({ type: "text", text: caption });
    if (image.preview !== undefined) content.push(image.preview.block, { type: "text", text: image.preview.note });
    content.push(image.block);
    text = [];
  };
  let cursor = 0;
  for (const { image, at } of inline) {
    text.push(windowed.output.slice(cursor, at).replace(/\n$/, ""));
    show(image);
    cursor = at;
  }
  text.push(windowed.output.slice(cursor), ...notes);
  for (const image of placed.filter((candidate) => !fits(candidate.at))) show(image);
  const rest = joinLines(text);
  if (rest !== "") content.push({ type: "text", text: rest });
  return content;
}

async function attachToolMedia(
  payload: ToolResultPayload | undefined,
  exec: ToolExecution,
  toolUse: ToolUseEvent,
): Promise<AttachedMedia> {
  const attached: AttachedMedia = { placed: [], images: [], shown: [], notes: [], failed: false };
  if (payload === undefined || payload.media.length === 0) return attached;
  const maxBytes = inlineImageBytesFor(exec.limits, toolUse.name);
  let inlinedBytes = 0;
  const skipped: string[] = [];

  for (const [index, item] of payload.media.entries()) {
    const saved = await saveToolMedia(item, exec, toolUse);
    const unsaved = [saved === undefined ? exec.ctx.texts.render("tool_media_unsaved", { label: item.label }) : undefined].filter((note) => note !== undefined);
    if (saved !== undefined) {
      exec.sendDirect({
        type: "send_image",
        ...(exec.rid !== undefined ? { rid: exec.rid } : {}),
        path: saved.path,
        caption: item.label,
        data: item.data,
      });
    }
    const original: ImageRef = {
      path: saved?.path ?? `tool-image:${toolUse.id}:${String(index)}`,
      caption: item.label,
      data: item.data,
      ...(saved === undefined ? {} : { sha256: saved.sha256 }),
    };
    if (attached.placed.length >= MAX_INLINE_TOOL_IMAGES || inlinedBytes >= maxBytes) {
      attached.notes.push(...unsaved);
      skipped.push(item.label);
      attached.images.push(original);
      continue;
    }
    try {
      const reduced = await reduceToolImage(item, exec, toolUse);
      const block: ContentBlock = { type: "image", source: reduced.source };
      const resolution = resolveImageBlock(block.source);
      if ("omitted" in resolution) throw new Error(exec.ctx.texts.render(resolution.omitted.reason, resolution.omitted.values) ?? "");
      const preview = await previewOf(item.label, reduced, exec, toolUse);
      const bytes = base64Bytes(block.source.data) + (preview?.bytes ?? 0);
      if (bytes > maxBytes - inlinedBytes) {
        attached.notes.push(...unsaved);
        skipped.push(item.label);
        attached.images.push(original);
        continue;
      }
      const note = toolImageNote(item, reduced, exec, toolUse);
      const attachedNote = exec.ctx.texts.render("tool_media_attached", { label: item.label, file: saved === undefined || item.path !== undefined ? undefined : saved.path });
      const notes = [...unsaved, note, attachedNote].filter((each) => each !== undefined);
      attached.placed.push({ block, notes, ...(item.at === undefined ? {} : { at: item.at }), ...(preview === undefined ? {} : { preview }) });
      inlinedBytes += bytes;
      attached.images.push({ ...original, data: block.source.data });
      if (saved !== undefined) {
        attached.shown.push({ path: saved.path, caption: item.label, sha256: saved.sha256 });
      }
    } catch (error) {
      attached.failed = true;
      attached.images.push(original);
      attached.notes.push(...unsaved);
      const failed = exec.ctx.texts.render("tool_media_failed", { label: item.label, error: error instanceof Error ? error.message : String(error) });
      if (failed !== undefined) attached.notes.push(failed);
    }
  }

  const skippedText = skipped.length > 0 ? skippedNote(exec.ctx.texts, skipped, maxBytes) : undefined;
  if (skippedText !== undefined) attached.notes.push(skippedText);
  return attached;
}

async function saveMediaFiles(files: readonly ToolMediaFile[], texts: Texts, folder: string): Promise<{ notes: string[]; failed: boolean }> {
  const notes: (string | undefined)[] = [];
  let failed = false;
  for (const file of files) {
    const bytes = Buffer.from(file.data, "base64");
    const path = join(folder, sha256Hex(bytes).slice(0, 16), file.name);
    try {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes);
      notes.push(texts.render("tool_media_file", { label: file.label, file: path, sound: file.mime_type.startsWith("audio/") ? "yes" : undefined }));
    } catch (error) {
      failed = true;
      notes.push(texts.render("tool_media_failed", { label: file.label, error: error instanceof Error ? error.message : String(error) }));
    }
  }
  return { notes: notes.filter((note) => note !== undefined), failed };
}

async function reduceToolImage(item: ToolMediaItem, exec: ToolExecution, toolUse: ToolUseEvent): Promise<ReducedImage> {
  const limits = exec.imageLimits ?? DEFAULT_IMAGE_LIMITS;
  const source = { type: "base64" as const, media_type: item.mime_type, data: item.data };
  if (item.original === true) return await reduceImage(source, ORIGINAL_IMAGE_SETTINGS, limits);
  return await reduceImage(source, toolImageSettings(exec, toolUse), { maxEdge: limits.maxEdge });
}

function toolImageSettings(exec: ToolExecution, toolUse: ToolUseEvent): ImageSettings {
  return imageSettingsFor(exec.ctx.images ?? defaultImagesConfig(), toolUse.name === "read" ? "read" : "mcp");
}

async function previewOf(label: string, full: ReducedImage, exec: ToolExecution, toolUse: ToolUseEvent): Promise<Preview | undefined> {
  const ceiling = imageBytesCeiling();
  if (ceiling === undefined || base64Bytes(full.source.data) <= ceiling) return undefined;
  const small = await reduceImage(full.source, imageSettingsWithin(toolImageSettings(exec, toolUse), ceiling));
  return { block: { type: "image", source: small.source }, note: previewNote(exec.ctx.texts, label, small.sent, full.sent), bytes: base64Bytes(small.source.data) };
}

function toolImageNote(item: ToolMediaItem, reduced: ReducedImage, exec: ToolExecution, toolUse: ToolUseEvent): string | undefined {
  const read = (exec.ctx.images ?? defaultImagesConfig()).read;
  const fromFile = item.reducedFrom === undefined ? reduced : { ...reduced, original: item.reducedFrom, changed: true };
  if (toolUse.name !== "read" || !fromFile.changed || !read.tell_model) return undefined;
  const limits = exec.imageLimits ?? DEFAULT_IMAGE_LIMITS;
  return reductionNote(exec.ctx.texts, {
    item,
    reduced: fromFile,
    tier: limits.tier,
    fullSize: fullResolution(fromFile.original.dimensions, limits),
    offerOriginal: read.allow_original,
  });
}

function skippedNote(texts: Texts, labels: readonly string[], maxBytes: number): string | undefined {
  return texts.render("tool_media_skipped", { labels: listSome(texts, labels), off: maxBytes === 0 ? "yes" : undefined, images: String(MAX_INLINE_TOOL_IMAGES), bytes: String(maxBytes) });
}

async function saveToolMedia(
  item: ToolMediaItem,
  exec: ToolExecution,
  toolUse: ToolUseEvent,
): Promise<{ path: string; sha256: string } | undefined> {
  const bytes = Buffer.from(item.data, "base64");
  if (item.path !== undefined && item.reducedFrom === undefined && insideWorkspace(item.path, exec.ctx.workspaceDir)) {
    return { path: item.path, sha256: sha256Hex(bytes) };
  }
  const cache = exec.ctx.cacheDir;
  if (cache === undefined || cache === "") return undefined;
  try {
    const kept = await keepCachedImage(toolImageCacheDir(cache, exec.ctx.characterName), bytes, EXTENSION_BY_MIME[item.mime_type] ?? "bin");
    if (kept.added) noteCachedImages(cache, bytes.byteLength);
    return { path: kept.path, sha256: kept.sha256 };
  } catch (e) {
    shoreLog.warn(`shore: failed to save ${toolUse.name} image result: ${String(e)}`);
    return undefined;
  }
}

function notOffered(texts: Texts, name: string, schemas: ToolSchemas): string {
  const now = TOOLS_NOW_IN_THE_SHELL.get(name);
  return now !== undefined && schemas.has("bash")
    ? texts.always("tool_in_shell", { instead: now })
    : texts.always("tool_not_offered");
}

export function argumentRejection(
  texts: Texts,
  toolUse: ToolUseEvent,
  schemas: ToolSchemas | undefined,
): string | undefined {
  const unparsed = toolUse.input_error === undefined ? undefined : texts.always("tool_arg_json", { why: toolUse.input_error, chars: String(toolUse.input_length ?? 0) });
  const reason =
    unparsed ?? (schemas !== undefined && !schemas.has(toolUse.name)
      ? notOffered(texts, toolUse.name, schemas)
      : schemaViolation(texts, schemas?.get(toolUse.name), toolUse.input));
  if (reason === undefined) return undefined;
  return texts.always("tool_rejected", { tool: toolUse.name, reason });
}

function emitToolResult(
  exec: ToolExecution,
  toolUse: ToolUseEvent,
  output: string,
  isError: boolean,
  images: ImageRef[] = [],
): void {
  exec.sendDirect({
    type: "tool_result",
    ...(exec.rid !== undefined ? { rid: exec.rid } : {}),
    tool_id: toolUse.id,
    tool_name: toolUse.name,
    output,
    ...(images.length > 0 ? { images } : {}),
    is_error: isError,
  });
}

export function recordReportedMessage(
  intermediateMessages: Message[],
  role: Role,
  blocks: ContentBlock[],
  exec: Pick<ToolExecution, "now" | "newMessageId" | "onRecordTurn">,
  images: ImageRef[] = [],
): void | Promise<void> {
  const message: Message = {
    msg_id: exec.newMessageId(),
    role,
    content: deriveContentFromBlocks(blocks, true),
    images,
    content_blocks: blocks,
    timestamp: exec.now(),
  };
  intermediateMessages.push(message);
  return exec.onRecordTurn?.(message);
}

export interface NativeShell {
  env: Record<string, string>;
  close: () => void;
}

export interface NativeOutcome {
  output: string;
  isError: boolean;
  media?: ToolMediaItem[];
}

export type NativeStart =
  | { refused: string }
  | { command?: string; finish: (outcome: NativeOutcome) => Promise<string | undefined> };

export interface NativeTools {
  shell: () => Promise<NativeShell>;
  begin: (toolUse: ToolUseEvent) => Promise<NativeStart>;
}

export interface ToolPhase {
  onTurn?: (turn: import("../llm/types.ts").GenerateResponse) => void | Promise<void>;
  afterTurn?: (turn: import("../llm/types.ts").GenerateResponse) => void | Promise<void>;
  beforeTurn?: (request: import("../llm/types.ts").SidecarRequest) => void | Promise<void>;
  parallel?: boolean;
  readonly messages: Message[];
  runTool: (toolUse: ToolUseEvent) => Promise<ContentBlock>;
  recordTurn: (role: Role, blocks: ContentBlock[]) => void | Promise<void>;
  native?: NativeTools;
}


const PASSED_TO_COMMANDS = /^(LANG|LANGUAGE|LC_\w+|USER|LOGNAME)$/;

function passedThrough(): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => PASSED_TO_COMMANDS.test(name)));
}

export function lazyNative(make: () => Promise<NativeTools>): NativeTools {
  let made: Promise<NativeTools> | undefined;
  const tools = async (): Promise<NativeTools> => await (made ??= make());
  return {
    shell: async () => await (await tools()).shell(),
    begin: async (toolUse) => await (await tools()).begin(toolUse),
  };
}

export function watchedNative(native: NativeTools, ran: (toolUse: ToolUseEvent, outcome: NativeOutcome) => void, began: () => void = () => {}): NativeTools {
  return {
    shell: native.shell,
    begin: async (toolUse) => {
      began();
      const start = await native.begin(toolUse);
      if ("refused" in start) {
        ran(toolUse, { output: start.refused, isError: true });
        return start;
      }
      return {
        ...start,
        finish: async (outcome) => {
          ran(toolUse, outcome);
          return await start.finish(outcome);
        },
      };
    },
  };
}

export function nativeTools(exec: ToolExecution, keep: (id: string, pictures: ImageRef[]) => void = () => {}): NativeTools {
  const { ctx } = exec;
  const workspace = ctx.workspace ?? new CharacterWorkspace(ctx.workspaceDir);
  const root = resolve(workspace.dir);
  let shell: { env: Record<string, string | undefined>; pathFirst: string | undefined } = { env: {}, pathFirst: undefined };

  const kept = async (toolUse: ToolUseEvent, media: readonly ToolMediaItem[]): Promise<ImageRef[]> => {
    const pictures: ImageRef[] = [];
    for (const item of media) {
      const saved = await saveToolMedia(item, exec, toolUse);
      if (saved === undefined) continue;
      exec.sendDirect({ type: "send_image", ...(exec.rid !== undefined ? { rid: exec.rid } : {}), path: saved.path, caption: item.label, data: item.data });
      pictures.push({ path: saved.path, caption: item.label, data: item.data, sha256: saved.sha256 });
    }
    return pictures;
  };

  const refuse = (toolUse: ToolUseEvent, why: string): NativeStart => {
    emitToolResult(exec, toolUse, why, true);
    return { refused: why };
  };

  const bash = async (toolUse: ToolUseEvent, input: Record<string, unknown>): Promise<NativeStart> => {
    if (ctx.dryRun === true) return refuse(toolUse, ctx.texts.always("tool_dry_run", { tool: "bash" }));
    if (input["run_in_background"] === true) return refuse(toolUse, ctx.texts.always("bash_background"));
    try {
      await ctx.historyUpToDate?.();
    } catch (error) {
      shoreLog.warn(`shore: could not bring ${ctx.characterName}'s chat logs up to date before a command: ${String(error)}`);
    }
    const command = typeof input["command"] === "string" ? input["command"] : "";
    const wrapped = await workspace.shellLine("bash", [...BASH_ARGS, command], { env: shell.env, pathFirst: shell.pathFirst });
    const ran = Promise.withResolvers<undefined>();
    const started = Promise.withResolvers<undefined>();
    const write = async () => await withPromptChanges(ctx.texts, workspace, async () => {
      started.resolve(undefined);
      await ran.promise;
    }, ctx.deferEdit);
    const tracked = ctx.trackWorkspaceWrite === undefined ? write : async () => await ctx.trackWorkspaceWrite?.("bash", toolUse.input, write);
    const work = ctx.recordWorkspaceWrite === undefined ? tracked() : ctx.recordWorkspaceWrite(tracked);
    await Promise.race([started.promise, work.catch(() => undefined)]);
    return {
      ...(wrapped === undefined ? {} : { command: wrapped }),
      finish: async (outcome) => {
        ran.resolve(undefined);
        let changed: string[] = [];
        try {
          changed = ((await work) as { prompt_files_changed?: string[] } | undefined)?.prompt_files_changed ?? [];
        } catch (error) {
          shoreLog.warn(`shore: could not look at ${ctx.characterName}'s prompt files after a command: ${String(error)}`);
        }
        const note = changed.length === 0 ? undefined : ctx.texts.render("prompt_reload", { files: changed.join(", ") });
        emitToolResult(exec, toolUse, joinLines([outcome.output, ...(note === undefined ? [] : [note])]), outcome.isError);
        return note;
      },
    };
  };

  const read = async (toolUse: ToolUseEvent, input: Record<string, unknown>): Promise<NativeStart> => {
    const path = typeof input["file_path"] === "string" ? input["file_path"] : "";
    if (workspace.tools.user !== undefined) {
      const [readable] = await workspace.call("readable", { paths: [resolve(root, path)] });
      if (readable !== true) return refuse(toolUse, ctx.texts.always("read_unreadable", { path }));
    }
    return {
      finish: async (outcome) => {
        const pictures = await kept(toolUse, outcome.media ?? []);
        keep(toolUse.id, pictures);
        emitToolResult(exec, toolUse, outcome.output, outcome.isError, pictures);
        return undefined;
      },
    };
  };

  return {
    shell: async () => {
      const opened = await openShell(ctx);
      const env = { ...passedThrough(), ...bashEnvironment(ctx.characterName, root, root, opened.env) };
      shell = { env: { ...env, PWD: undefined }, pathFirst: opened.pathFirst };
      const path = opened.pathFirst === undefined ? undefined : `${opened.pathFirst}:${process.env.PATH ?? ""}`;
      return {
        env: Object.fromEntries(Object.entries({ ...env, PWD: undefined, ...(path === undefined ? {} : { PATH: path }) }).filter((entry): entry is [string, string] => entry[1] !== undefined)),
        close: opened.close,
      };
    },
    begin: async (toolUse) => {
      exec.sendDirect({ type: "tool_call", ...(exec.rid !== undefined ? { rid: exec.rid } : {}), tool_id: toolUse.id, tool_name: toolUse.name, input: toolUse.input });
      const input = (toolUse.input ?? {}) as Record<string, unknown>;
      try {
        if (toolUse.name === "bash") return await bash(toolUse, input);
        if (toolUse.name === "read") return await read(toolUse, input);
      } catch (error) {
        return refuse(toolUse, errorText(ctx.texts, error));
      }
      throw new Error(`${toolUse.name} is not a tool Claude Code runs for Shore`);
    },
  };
}

export function toolPhase(exec: ToolExecution, messages: Message[] = []): ToolPhase {
  const pictures = new Map<string, ImageRef[]>();
  const taken = (id: string): ImageRef[] => {
    const shown = pictures.get(id) ?? [];
    pictures.delete(id);
    return shown;
  };
  return {
    messages,
    ...(exec.ctx.trackWorkspaceWrite === undefined ? {} : { parallel: false }),
    native: nativeTools(exec, (id, shown) => { pictures.set(id, shown); }),
    runTool: async (toolUse) => {
      const run = await runToolUse(toolUse, exec);
      pictures.set(toolUse.id, run.pictures);
      return run.block;
    },
    recordTurn: (role, blocks) => recordReportedMessage(messages, role, blocks, exec, blocks.flatMap((block) => block.type === "tool_result" ? taken(block.tool_use_id) : [])),
  };
}
