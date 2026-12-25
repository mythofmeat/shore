import { required } from "../util/required.ts";

import { hostZone } from "../ledger/zoned";
import { formatWallClock } from "./wall_clock.ts";
import type { ContentBlock, ImageRef, Message, MessageNote, Role } from "./types";
import { estimateTokens, withSafetyMargin } from "./tokens.ts";
import type { Sent } from "./embeds.ts";
import { base64ImageDimensions, fileImageDimensions } from "../llm/image_dimensions.ts";
import { HIGH_RESOLUTION_IMAGE_TIER, imageTokens, sentImageTokens, type ImageTier } from "../llm/image_tokens.ts";
import { findModelCopy } from "../llm/images.ts";
import { MEDIA_BYTES_PER_TOKEN } from "../llm/media_support.ts";
import { base64Bytes } from "../util/base64.ts";
import { isToolResultOnly } from "./message_store.ts";
import { pinnedCommand } from "./projects.ts";
import { renderOverviewPart, type Overview } from "./overview.ts";
import type { ShorePromptPart } from "../config/app.ts";
import { DEFAULT_MAX_CONTEXT_TOKENS, DEFAULT_MAX_OUTPUT_TOKENS } from "../config/model_defaults.ts";
import { renderTemplate } from "../texts/template.ts";
import type { Texts, TextValues } from "../texts/texts.ts";

export const NEARLY_FULL_FRACTION = 0.9;


const TIME_GAP_THRESHOLD_SECS = 1_800;

const HOURLY_MARKER_INTERVAL_SECS = 3_600;

const ONE_AND_HALF_HOURS_SECS = 5_400;
const EIGHTEEN_HOURS_SECS = 64_800;
const THIRTY_SIX_HOURS_SECS = 129_600;
const SECS_PER_HOUR = 3_600;
const SECS_PER_DAY = 86_400;

export type UserTimestampMode = "never" | "always" | "auto";

interface SystemBlock {
  label: string;
  content: string;
}

export interface PromptMessage {
  role: Role;
  content: string;
  images: ImageRef[];
  content_blocks: ContentBlock[];
  provider_key?: string;
  model?: string;
}

export interface PromptSource {
  msg_id: string | undefined;
  notes: MessageNote[];
}

export interface AssembledPrompt {
  system: SystemBlock[];
  messages: PromptMessage[];
  sources: PromptSource[];
  messageBudget: number;
  opening: string | undefined;
}

export interface ThreadPrompt {
  overview: Overview;
  pins: readonly { pin: string; content: string | undefined }[];
}

export type PromptSection =
  | { label: string; text: string | undefined; template: boolean }
  | { shore: ShorePromptPart };

export interface PromptParams {
  thread?: ThreadPrompt | undefined;
  character_name: string;
  display_name: string;
  sections: readonly PromptSection[];
  kept_system?: readonly SystemBlock[] | undefined;
  has_prior_context: boolean;
  archived_last_at?: string | undefined;
  handover?: string | undefined;
  messages: Message[];
  max_context_tokens?: number | undefined;
  max_output_tokens?: number | undefined;
  user_timestamp_mode: UserTimestampMode;
  image_tier?: ImageTier | undefined;
  texts: Texts;
}

export function assemblePrompt(
  params: PromptParams,
  timeZone: string = hostZone(),
): AssembledPrompt {
  const maxContext = params.max_context_tokens ?? DEFAULT_MAX_CONTEXT_TOKENS;
  const maxOutput = params.max_output_tokens ?? DEFAULT_MAX_OUTPUT_TOKENS;

  const system = params.kept_system === undefined ? buildSystemBlocks(params, timeZone) : [...params.kept_system];
  const opening = threadOpening(params.texts, params.handover);
  const availableForMessages = availableMessageTokens(system, maxContext, maxOutput, opening);
  const { trimmed, dropped } = trimMessages(
    params.texts,
    params.messages,
    availableForMessages,
    params.has_prior_context,
    params.archived_last_at,
    opening !== undefined,
    params.user_timestamp_mode,
    timeZone,
    params.image_tier ?? HIGH_RESOLUTION_IMAGE_TIER,
  );

  return {
    system,
    messages: trimmed.map(({ pm }) => pm),
    sources: trimmed.map(({ source }) => source),
    messageBudget: availableForMessages,
    opening: opening !== undefined && dropped ? `${opening}\n\n${params.texts.always("earlier_not_shown")}` : opening,
  };
}

function pinSection(texts: Texts, pin: string, content: string | undefined): string | undefined {
  const command = pinnedCommand(pin);
  const shown = content?.trimEnd();
  return command === undefined ? texts.render("pinned_file", { path: pin, content: shown }) : texts.render("pinned_command", { command, output: shown });
}

function projectBlock(texts: Texts, thread: ThreadPrompt): string | undefined {
  const project = thread.overview.here.project;
  if (project === undefined) return undefined;
  const heading = texts.render("project", { name: project.name, instructions: project.instructions, files: thread.pins.length === 0 ? undefined : "yes" });
  return [heading, ...thread.pins.map(({ pin, content }) => pinSection(texts, pin, content))].filter((part) => part !== undefined).join("\n\n");
}

export type SystemParams = Pick<PromptParams, "thread" | "character_name" | "display_name" | "sections" | "texts">;

export function buildSystemBlocks(params: SystemParams, timeZone: string = hostZone()): SystemBlock[] {
  const vars = new Map<string, string>([
    ["char", params.character_name],
    ["character_name", params.character_name],
    ["user", params.display_name],
    ["date", ""],
    ["time", ""],
  ]);

  return params.sections.flatMap((section): SystemBlock[] => {
    if (!("shore" in section)) {
      const content = section.template ? renderTemplate(section.text ?? "", vars) : section.text ?? "";
      return content.trim() === "" ? [] : [{ label: section.label, content }];
    }
    const content = shoreBlock(params, section.shore, timeZone);
    return content === undefined || content === "" ? [] : [{ label: section.shore, content }];
  });
}

function shoreBlock({ texts, thread, character_name, display_name }: SystemParams, part: ShorePromptPart, timeZone: string): string | undefined {
  if (part === "shell" || part === "text_before_tools") return texts.render(part, { user: display_name, char: character_name });
  if (thread === undefined) return undefined;
  return part === "project" ? projectBlock(texts, thread) : renderOverviewPart(texts, part, thread.overview, display_name, timeZone);
}

export function threadOpening(texts: Texts, handover: string | undefined): string | undefined {
  return handover === undefined ? undefined : texts.always("handed_over", { handover });
}

export function messageBudgetFor(system: SystemBlock[], maxContext: number | undefined, maxOutput: number | undefined, opening: string | undefined): number {
  return availableMessageTokens(system, maxContext ?? DEFAULT_MAX_CONTEXT_TOKENS, maxOutput ?? DEFAULT_MAX_OUTPUT_TOKENS, opening);
}

function availableMessageTokens(
  system: SystemBlock[],
  maxContext: number,
  maxOutput: number,
  opening: string | undefined,
): number {
  const systemTokens = estimateTokens(system.map((b) => b.content).join("\n"));
  return withSafetyMargin(maxContext - maxOutput - systemTokens - estimateTokens(opening ?? ""));
}

function estimateBlockTokens(block: ContentBlock, tier: ImageTier): number {
  switch (block.type) {
    case "text":
      return estimateTokens(block.text);
    case "thinking":
      return estimateTokens(block.thinking);
    case "tool_use":
      return estimateTokens(block.name) + estimateTokens(JSON.stringify(block.input));
    case "redacted_thinking":
      return 0;
    case "tool_result":
      return typeof block.content === "string"
        ? estimateTokens(block.content)
        : block.content.reduce((total, inner) => total + estimateBlockTokens(inner, tier), 0);
    case "image":
      return sentImageTokens(base64ImageDimensions(block.source.data), tier);
    case "media":
      return Math.ceil(base64Bytes(block.source.data) / MEDIA_BYTES_PER_TOKEN);
  }
}

function attachedImageTokens(image: ImageRef, tier: ImageTier): number {
  const copy = findModelCopy(image.path);
  if (copy !== undefined) return sentImageTokens(fileImageDimensions(copy.path), tier);
  const dimensions = image.data !== undefined && image.data.length > 0
    ? base64ImageDimensions(image.data)
    : fileImageDimensions(image.path);
  return imageTokens(dimensions, tier);
}

export function estimateMessageTokens(
  msg: Message,
  tier: ImageTier = HIGH_RESOLUTION_IMAGE_TIER,
): number {
  return msg.content_blocks.reduce(
    (total, block) => total + estimateBlockTokens(block, tier),
    estimateTokens(msg.prompt_changes ?? "") + (isToolResultOnly(msg) ? 0 : msg.images.reduce((total, image) => image.embed === undefined && image.file !== true ? total + attachedImageTokens(image, tier) : total, 0)),
  );
}

export function estimateHistoryTokens(
  messages: readonly Message[],
  tier: ImageTier = HIGH_RESOLUTION_IMAGE_TIER,
): number {
  return messages.reduce((total, message) => total + estimateMessageTokens(message, tier), 0);
}

function gapPhrase(texts: Texts, gapSecs: number): string {
  return lengthPhrase(texts, Math.max(gapSecs, SECS_PER_HOUR));
}

function lengthUnit(gapSecs: number): TextValues {
  if (gapSecs < SECS_PER_HOUR) {
    const minutes = Math.round(gapSecs / 60);
    return minutes <= 1 ? { a_minute: "yes" } : { minutes: String(minutes) };
  }
  if (gapSecs < ONE_AND_HALF_HOURS_SECS) return { about_an_hour: "yes" };
  if (gapSecs < EIGHTEEN_HOURS_SECS) return { hours: String(Math.round(gapSecs / SECS_PER_HOUR)) };
  if (gapSecs < THIRTY_SIX_HOURS_SECS) return { about_a_day: "yes" };
  return { days: String(Math.round(gapSecs / SECS_PER_DAY)) };
}

export function lengthPhrase(texts: Texts, gapSecs: number): string {
  return texts.render("length", { a_minute: undefined, minutes: undefined, about_an_hour: undefined, hours: undefined, about_a_day: undefined, days: undefined, ...lengthUnit(gapSecs) }) ?? "";
}

function lastElsewhere(texts: Texts, elsewhere: Message["last_elsewhere"], instantMs: number): { last_thread: string; last_length: string } | undefined {
  if (elsewhere === undefined) return undefined;
  const at = parseRfc3339(elsewhere.at);
  if (at === undefined) return undefined;
  return { last_thread: elsewhere.thread, last_length: lengthPhrase(texts, gapSeconds(at, instantMs)) };
}

function formatTimeMarker(
  texts: Texts,
  gapSecs: number | undefined,
  instantMs: number,
  timeZone: string,
  elsewhere?: Message["last_elsewhere"],
): string | undefined {
  const now = formatWallClock(texts, instantMs, timeZone);
  if (gapSecs === undefined || gapSecs < TIME_GAP_THRESHOLD_SECS) return texts.render("time", { now });
  return texts.render("time_later", { gap: gapPhrase(texts, gapSecs), now, ...lastElsewhere(texts, elsewhere, instantMs) });
}

export function quoted(text: string): string {
  return text.split("\n").map((line) => line.trim() === "" ? ">" : `> ${line}`).join("\n");
}

function gapSeconds(fromMs: number, toMs: number): number {
  return Math.trunc((toMs - fromMs) / 1000);
}

const RFC3339 = /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/;

function parseRfc3339(ts: string): number | undefined {
  if (!RFC3339.test(ts)) return undefined;
  const ms = Date.parse(ts);
  return Number.isNaN(ms) ? undefined : ms;
}

function isToolLoopMessage(role: Role, blocks: ContentBlock[]): boolean {
  if (blocks.length === 0) return false;
  if (role === "user") return blocks.every((b) => b.type === "tool_result");
  return role === "assistant" && !blocks.some((b) => b.type === "text" && b.text !== "") && blocks.some((b) => b.type === "tool_use");
}

function trimMessages(
  texts: Texts,
  messages: Message[],
  tokenBudget: number,
  hasPriorContext: boolean,
  archivedLastAt: string | undefined,
  opened: boolean,
  mode: UserTimestampMode,
  timeZone: string,
  imageTier: ImageTier,
): { trimmed: { pm: PromptMessage; source: PromptSource }[]; dropped: boolean } {
  const selected: { pm: PromptMessage; id: string; ts: string; wake: boolean; setOff: string | undefined; failed: boolean; elsewhere: Message["last_elsewhere"]; changes: string | undefined }[] = [];
  let usedTokens = 0;

  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = required(messages[i]);
    const msgTokens = estimateMessageTokens(msg, imageTier);
    if (usedTokens + msgTokens > tokenBudget && selected.length > 0) break;
    usedTokens += msgTokens;
    selected.push({
      pm: {
        role: msg.role,
        content: msg.content,
        images: [...msg.images],
        content_blocks: [...msg.content_blocks],
        ...(msg.provider_key !== undefined ? { provider_key: msg.provider_key } : {}),
        ...(msg.model !== undefined ? { model: msg.model } : {}),
      },
      id: msg.msg_id,
      ts: msg.timestamp,
      wake: msg.role === "assistant" && msg.origin === "autonomous",
      setOff: msg.wake?.set_off,
      failed: msg.failed !== undefined,
      elsewhere: msg.last_elsewhere,
      changes: msg.prompt_changes,
    });
  }
  selected.reverse();

  while (selected.length > 0 && isToolLoopMessage(required(selected[0]).pm.role, required(selected[0]).pm.content_blocks)) {
    selected.shift();
  }

  const dropped = messages.length - selected.length;
  const lostContext = hasPriorContext || dropped > 0;

  const before = dropped > 0 ? required(messages[dropped - 1]).timestamp : archivedLastAt;
  let prevMs = before === undefined ? undefined : parseRfc3339(before);
  let lastMarkerMs: number | undefined;
  let unsent: ImageRef[] = [];
  const result: { pm: PromptMessage; source: PromptSource }[] = [];
  const startWith = (pm: PromptMessage, text: string, notes: MessageNote[]): void => {
    pm.content = `${text}\n\n${pm.content}`;
    pm.content_blocks = [{ type: "text", text }, ...pm.content_blocks];
    notes.unshift({ place: "start", text });
  };
  const noticed = (pm: PromptMessage, notes: MessageNote[]): PromptMessage => {
    const notice = unsentNotice(texts, unsent);
    unsent = [];
    if (notice !== undefined) startWith(pm, notice, notes);
    return pm;
  };

  for (const { pm, id, ts, wake, setOff, failed, elsewhere, changes } of selected) {
    const currentMs = parseRfc3339(ts);
    const notes: MessageNote[] = [];

    if (wake) result.push(addedTurn(noticed(syntheticUserTurn(wakeMarker(texts, currentMs, mode, timeZone, setOff)), [])));
    const written = pm.role === "user" && !isToolLoopMessage(pm.role, pm.content_blocks);
    if (written) noticed(pm, notes);
    if (written && changes !== undefined) startWith(pm, changes, notes);

    const first = pm.content_blocks[0];
    if (written && currentMs !== undefined && first?.type === "text") {
      const gap = prevMs === undefined ? undefined : gapSeconds(prevMs, currentMs);
      const bigGap = gap !== undefined && gap >= TIME_GAP_THRESHOLD_SECS;
      const due = bigGap || (lastMarkerMs === undefined ? lostContext : gapSeconds(lastMarkerMs, currentMs) >= HOURLY_MARKER_INTERVAL_SECS);

      const marker = mode === "always" || (mode === "auto" && due) ? formatTimeMarker(texts, gap, currentMs, timeZone, elsewhere) : undefined;
      if (marker !== undefined) {
        pm.content = `${marker}\n\n${pm.content}`;
        pm.content_blocks = [
          { type: "text", text: `${marker}\n\n${first.text}` },
          ...pm.content_blocks.slice(1),
        ];
        notes.unshift({ place: "start", text: marker });
        lastMarkerMs = currentMs;
      }
    }

    const cut = failed ? texts.render("reply_failed", {}) : undefined;
    if (cut !== undefined) {
      pm.content = `${pm.content}\n\n${cut}`;
      pm.content_blocks = [...pm.content_blocks, { type: "text", text: cut }];
      notes.push({ place: "end", text: cut });
    }

    if (currentMs !== undefined) prevMs = currentMs;
    if (pm.role === "assistant") unsent.push(...pm.images);
    result.push({ pm, source: { msg_id: id, notes } });
  }

  if (!opened && result.find(({ pm }) => pm.role !== "system")?.pm.role === "assistant") {
    result.unshift(addedTurn(syntheticUserTurn(texts.always(lostContext ? "earlier_not_shown" : "opened_by_you"))));
  }

  return { trimmed: result, dropped: dropped > 0 };
}

export function unsentNotice(texts: Texts, images: readonly Sent[]): string | undefined {
  const problems = [...new Set(images.flatMap((image) => typeof image.embed === "string" && typeof image.problem === "string" ? [texts.always("picture_send_problem", { picture: image.embed, problem: image.problem })] : []))];
  if (problems.length === 0) return undefined;
  return texts.render("pictures_not_sent", { pictures: problems.map((problem) => `- ${problem}`).join("\n") });
}

function addedTurn(pm: PromptMessage): { pm: PromptMessage; source: PromptSource } {
  return { pm, source: { msg_id: undefined, notes: [] } };
}

function syntheticUserTurn(text: string): PromptMessage {
  return { role: "user", content: text, images: [], content_blocks: [{ type: "text", text }] };
}

export function wakeMarker(texts: Texts, instantMs: number | undefined, mode: UserTimestampMode, timeZone: string, setOff?: string): string {
  const marker = texts.always("wake_turn", { at: mode === "never" || instantMs === undefined ? undefined : formatWallClock(texts, instantMs, timeZone) });
  return setOff === undefined ? marker : `${marker}\n\n${setOff}`;
}
