import { limitRequestImages } from "../prepare_images.ts";
import {
  GoogleGenAI,
  HarmBlockThreshold,
  HarmCategory,
  ThinkingLevel,
  type Content,
  type FunctionDeclaration,
  type GenerateContentConfig,
  type GenerateContentParameters,
  type GenerateContentResponse as GeminiResponse,
  type Part,
  type SafetySetting,
  type ThinkingConfig,
  type Tool,
} from "@google/genai";

import { requestTexts, resolveImageBlock, unnamedOmission, type ImagePlace } from "../images.ts";
import { Texts } from "../../texts/texts.ts";
import type { ContentBlock } from "../../engine/types.ts";
import type { LlmError } from "../errors.ts";
import type {
  GenerateResponse,
  SidecarProvider,
  SidecarRequest,
  StreamEvent,
  SystemContent,
  ToolDefinition,
  Usage,
  WireMessage,
} from "../types.ts";
import { toolResultImages, toolResultText } from "../types.ts";
import { replayableMessages } from "../replay.ts";
import { mediaFromTool, toolResultMedia, type MediaBlock } from "../media_support.ts";

type GeminiSchema = NonNullable<FunctionDeclaration["parameters"]>;

const SAFETY_CATEGORIES = [
  HarmCategory.HARM_CATEGORY_HARASSMENT,
  HarmCategory.HARM_CATEGORY_HATE_SPEECH,
  HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
  HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
  HarmCategory.HARM_CATEGORY_CIVIC_INTEGRITY,
];

export class GeminiProvider implements SidecarProvider {
  async *stream(req: SidecarRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
    req = await limitRequestImages(req);
    const { client, params } = buildGeminiCall(req, signal);
    const stream = await client.models.generateContentStream(params);
    yield* geminiStreamEvents(req.model, stream);
  }

  async generate(req: SidecarRequest, signal?: AbortSignal): Promise<GenerateResponse> {
    req = await limitRequestImages(req);
    const startedAt = Date.now();
    const { client, params } = buildGeminiCall(req, signal);
    const response = await client.models.generateContent(params);
    return geminiGenerateResponse(req.model, response, Date.now() - startedAt);
  }
}

function buildGeminiCall(
  req: SidecarRequest,
  signal?: AbortSignal,
): { client: GoogleGenAI; params: GenerateContentParameters } {
  const httpOptions: {
    apiVersion: string;
    retryOptions: { attempts: number };
    baseUrl?: string;
  } = {
    apiVersion: "v1beta",
    retryOptions: { attempts: 1 },
  };
  if (req.base_url !== undefined) httpOptions.baseUrl = req.base_url.replace(/\/+$/, "");

  return {
    client: new GoogleGenAI({ apiKey: req.api_key, httpOptions }),
    params: buildGeminiParams(req, signal),
  };
}

export function buildGeminiParams(
  req: SidecarRequest,
  signal?: AbortSignal,
): GenerateContentParameters {
  const config = buildGeminiConfig(req, signal);
  return {
    model: req.model,
    contents: translateMessages(replayableMessages(req), isThirdGeneration(req), requestTexts(req)),
    config,
  };
}

function buildGeminiConfig(req: SidecarRequest, signal?: AbortSignal): GenerateContentConfig {
  const config: GenerateContentConfig = {
    maxOutputTokens: req.max_tokens,
    safetySettings: safetySettings(),
  };
  if (signal !== undefined) config.abortSignal = signal;
  if (req.temperature !== undefined) config.temperature = req.temperature;
  if (req.top_p !== undefined) config.topP = req.top_p;

  const thinkingConfig = buildThinkingConfig(req);
  if (thinkingConfig !== undefined) config.thinkingConfig = thinkingConfig;

  const tools = translateTools(req.tools);
  if (tools !== undefined) config.tools = tools;

  const systemInstruction = translateSystem(req.system);
  if (systemInstruction !== undefined) config.systemInstruction = systemInstruction;

  return config;
}

function geminiLevelName(effort: string): ThinkingLevel | undefined {
  const wanted = effort.toLowerCase();
  return Object.values(ThinkingLevel).find((level) => level.toLowerCase() === wanted);
}

export async function* geminiStreamEvents(
  model: string,
  chunks: AsyncIterable<GeminiResponse>,
  now: () => number = Date.now,
): AsyncIterable<StreamEvent> {
  const startedAt = now();
  let firstTokenAt = 0;
  const markFirst = () => {
    if (firstTokenAt === 0) firstTokenAt = now();
  };

  yield { type: "start", model };

  const functionCalls: Array<{ id?: string; thought_signature?: string; name: string; args: unknown }> = [];
  let textAccum = "";
  let finishReason: string | undefined;
  let usage = emptyUsage();

  for await (const chunk of chunks) {
    const candidate = chunk.candidates?.[0];
    for (const part of candidate?.content?.parts ?? []) {
      if (typeof part.text === "string" && part.text.length > 0) {
        markFirst();
        if (part.thought === true) {
          yield { type: "thinking", text: part.text };
          if (typeof part.thoughtSignature === "string" && part.thoughtSignature.length > 0) {
            yield { type: "thinking_signature", signature: part.thoughtSignature };
          }
        } else {
          textAccum += part.text;
          yield { type: "text", text: part.text };
        }
      } else if (part.functionCall !== undefined) {
        functionCalls.push({
          ...(part.thoughtSignature === undefined ? {} : { thought_signature: part.thoughtSignature }),
          ...(part.functionCall.id === undefined ? {} : { id: part.functionCall.id }),
          name: part.functionCall.name ?? "",
          args: part.functionCall.args ?? {},
        });
      }
    }

    if (candidate?.finishReason !== undefined || chunk.promptFeedback?.blockReason !== undefined) {
      finishReason = normalizeFinishReason(candidate?.finishReason);
    }
    if (chunk.usageMetadata !== undefined) {
      usage = extractGeminiUsage(chunk.usageMetadata);
    }
  }

  if (finishReason === undefined) throw { kind: "incomplete_stream" } satisfies LlmError;

  for (const [idx, call] of functionCalls.entries()) {
    markFirst();
    yield { type: "tool_use", id: call.id ?? `gemini_call_${idx}`, name: call.name, input: call.args, ...(call.thought_signature === undefined ? {} : { thought_signature: call.thought_signature }) };
  }

  const total = now() - startedAt;
  yield {
    type: "done",
    content: textAccum,
    finish_reason: finishReason === "end_turn" && functionCalls.length > 0 ? "tool_use" : finishReason,
    usage,
    timing: {
      total_ms: total,
      time_to_first_token_ms: firstTokenAt === 0 ? total : firstTokenAt - startedAt,
    },
  };
}

export function geminiGenerateResponse(
  model: string,
  response: GeminiResponse,
  totalMs: number,
): GenerateResponse {
  const candidate = response.candidates?.[0];
  let textAccum = "";
  const content_blocks: ContentBlock[] = [];
  let toolCallIdx = 0;

  for (const part of candidate?.content?.parts ?? []) {
    if (typeof part.text === "string" && part.text.length > 0) {
      if (part.thought === true) {
        const block: ContentBlock = { type: "thinking", thinking: part.text };
        if (typeof part.thoughtSignature === "string" && part.thoughtSignature.length > 0) {
          block.signature = part.thoughtSignature;
        }
        content_blocks.push(block);
      } else {
        textAccum += part.text;
        content_blocks.push({ type: "text", text: part.text });
      }
    } else if (part.functionCall !== undefined) {
      const name = part.functionCall.name ?? "";
      content_blocks.push({
        type: "tool_use",
        id: part.functionCall.id ?? `gemini_call_${toolCallIdx++}`,
        name,
        input: part.functionCall.args ?? {},
        ...(part.thoughtSignature === undefined ? {} : { thought_signature: part.thoughtSignature }),
      });
    }
  }

  return {
    content: textAccum,
    content_blocks,
    finish_reason: normalizeFinishReason(candidate?.finishReason) === "end_turn" && content_blocks.some((block) => block.type === "tool_use") ? "tool_use" : normalizeFinishReason(candidate?.finishReason),
    usage: extractGeminiUsage(response.usageMetadata),
    timing: { total_ms: totalMs, time_to_first_token_ms: totalMs },
    model,
  };
}

export function translateMessages(messages: WireMessage[], thirdGeneration = false, texts: Texts = new Texts()): Content[] {
  const toolIdToName = new Map<string, string>();
  const contents: Content[] = [];
  for (const msg of messages) {
    if (msg.role === "system") {
      const text = extractSystemText(msg.content);
      contents.push({ role: "user", parts: [{ text }] });
      continue;
    }

    for (const block of msg.content) if (block.type === "tool_use") toolIdToName.set(block.id, block.name);
    const role = msg.role === "assistant" ? "model" : "user";
    const parts = translateParts(msg.content, toolIdToName, thirdGeneration, texts);
    if (parts.length > 0) contents.push({ role, parts });
  }

  mergeConsecutiveRoles(contents);
  return contents;
}

function geminiImage(texts: Texts, source: Parameters<typeof resolveImageBlock>[0], place: ImagePlace): Part[] | { mimeType: string; data: string } {
  const resolution = resolveImageBlock(source);
  if ("omitted" in resolution) return unnamedOmission(texts, place, resolution.omitted).map((block) => ({ text: block.type === "text" ? block.text : "" }));
  return { mimeType: resolution.image.mediaType, data: resolution.image.base64 };
}

function geminiMedia(block: MediaBlock): Part {
  const type = block.source.media_type;
  return { inlineData: { mimeType: type === "audio/mpeg" ? "audio/mp3" : type, data: block.source.data } };
}

function translateParts(content: WireMessage["content"], toolIdToName: Map<string, string>, thirdGeneration: boolean, texts: Texts): Part[] {
  const parts: Part[] = [];
  for (const block of content) {
    switch (block.type) {
      case "text":
        parts.push({ text: block.text });
        break;
      case "tool_use":
        parts.push({ functionCall: { id: block.id, name: block.name, args: toRecord(block.input) }, ...(block.thought_signature === undefined ? {} : { thoughtSignature: block.thought_signature }) });
        break;
      case "tool_result": {
        const name = toolIdToName.get(block.tool_use_id) ?? block.tool_use_id;
        const images = toolResultImages(block.content);
        const response: NonNullable<Part["functionResponse"]> = {
          id: block.tool_use_id, name,
          response: block.is_error === true ? { error: toolResultText(block.content) } : { result: toolResultText(block.content) },
        };
        parts.push({ functionResponse: response });
        for (const image of images) {
          const inlineData = geminiImage(texts, image.source, "image_in_tool_result");
          if (Array.isArray(inlineData)) {
            response.response = { error: [toolResultText(block.content), ...inlineData.map((part) => part.text)].join("\n") };
          } else if (thirdGeneration) {
            (response.parts ??= []).push({ inlineData });
          } else {
            const label = texts.render("image_from_tool_one", { tool: name, id: block.tool_use_id });
            parts.push(...(label === undefined ? [] : [{ text: label }]), { inlineData });
          }
        }
        for (const media of toolResultMedia(block.content)) {
          const label = mediaFromTool(texts, media, name, block.tool_use_id);
          parts.push(...(label === undefined ? [] : [{ text: label }]), geminiMedia(media));
        }
        break;
      }
      case "media":
        parts.push(geminiMedia(block));
        break;
      case "image": {
        const inlineData = geminiImage(texts, block.source, "image_in_message");
        parts.push(...(Array.isArray(inlineData) ? inlineData : [{ inlineData }]));
        break;
      }
      case "thinking":
        if (block.signature !== undefined && block.signature.length > 0) {
          parts.push({ text: block.thinking, thought: true, thoughtSignature: block.signature });
        }
        break;
      case "redacted_thinking":
        break;
    }
  }
  return parts;
}

export function mergeConsecutiveRoles(contents: Content[]): void {
  const merged: Content[] = [];

  for (const msg of contents) {
    const role = msg.role ?? "";
    const parts = msg.parts ?? [];
    const prev = merged[merged.length - 1];
    if (prev?.role !== role || prev.parts === undefined) {
      merged.push({ role, parts: [...parts] });
      continue;
    }

    for (const part of parts) {
      const isPlainText = part.text !== undefined && part.thought !== true;
      if (!isPlainText) {
        prev.parts.push(part);
        continue;
      }

      const last = prev.parts[prev.parts.length - 1];
      if (last?.text !== undefined && last.thought !== true) {
        prev.parts[prev.parts.length - 1] = {
          ...last,
          text: `${last.text ?? ""}\n\n${part.text ?? ""}`,
        };
      } else {
        prev.parts.push(part);
      }
    }
  }

  contents.splice(0, contents.length, ...merged);
}

function translateSystem(system: SystemContent | undefined): Content | undefined {
  const parts = (system ?? []).map((b) => ({ text: b.text }));
  return parts.length > 0 ? { parts } : undefined;
}

function translateTools(tools: ToolDefinition[] | undefined): Tool[] | undefined {
  if (tools === undefined || tools.length === 0) return undefined;
  const declarations: FunctionDeclaration[] = tools.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.input_schema as GeminiSchema,
  }));
  return [{ functionDeclarations: declarations }];
}

function buildThinkingConfig(req: SidecarRequest): ThinkingConfig | undefined {
  const amount = thinkingAmount(req);
  if (amount === undefined) return isThirdGeneration(req) ? { includeThoughts: true } : undefined;
  return amount.thinkingBudget === 0 ? amount : { ...amount, includeThoughts: true };
}

function thinkingAmount(req: SidecarRequest): ThinkingConfig | undefined {
  const opts = req.provider_options;
  if (opts === undefined) return undefined;

  const budget = opts.reasoning_budget_tokens;
  if (budget !== undefined) return { thinkingBudget: budget };

  const effort = opts.reasoning_effort;
  if (effort === undefined || effort.length === 0) return undefined;

  if (isThirdGeneration(req)) {
    const level = geminiLevelName(effort);
    return level !== undefined ? { thinkingLevel: level } : { thinkingBudget: -1 };
  }
  return { thinkingBudget: -1 };
}

function isThirdGeneration(req: SidecarRequest): boolean {
  const mode = req.provider_options?.gemini_thinking_mode;
  return mode === "level" || (mode !== "budget" && detectGeminiGeneration(req.model) >= 3);
}

export function detectGeminiGeneration(model: string): number {
  const idx = model.indexOf("gemini-");
  if (idx < 0) return 0;
  const after = model.slice(idx + "gemini-".length);
  const digits = after.match(/^\d+/)?.[0];
  return digits === undefined ? 0 : Number.parseInt(digits, 10);
}

function safetySettings(): SafetySetting[] {
  return SAFETY_CATEGORIES.map((category) => ({
    category,
    threshold: HarmBlockThreshold.OFF,
  }));
}

function extractSystemText(content: WireMessage["content"]): string {
  return content
    .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("");
}

function normalizeFinishReason(reason: string | undefined): string {
  switch (reason) {
    case "STOP":
      return "end_turn";
    case "MAX_TOKENS":
      return "max_tokens";
    case "SAFETY":
      return "safety";
    case "RECITATION":
      return "recitation";
    case "MALFORMED_FUNCTION_CALL":
      return "tool_use";
    case "end_turn":
    case "max_tokens":
    case "tool_use":
      return reason;
    default:
      return "end_turn";
  }
}

function extractGeminiUsage(meta: GeminiResponse["usageMetadata"] | undefined): Usage {
  const cacheRead = meta?.cachedContentTokenCount ?? 0;
  return {
    input_tokens: Math.max(0, (meta?.promptTokenCount ?? 0) - cacheRead),
    output_tokens: (meta?.candidatesTokenCount ?? 0) + (meta?.thoughtsTokenCount ?? 0),
    cache_read_tokens: cacheRead,
    cache_creation_tokens: 0,
  };
}

function emptyUsage(): Usage {
  return {
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_creation_tokens: 0,
  };
}

function toRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
