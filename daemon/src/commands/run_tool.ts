import { resolveDisplayName, TOOLS_NOW_IN_THE_SHELL, toolEnabled } from "../config/app.ts";
import type { LoadedConfig } from "../config/loader.ts";
import type { ToolTurn } from "../handler/generation.ts";
import { buildToolContext, type ToolContextDeps } from "../handler/tool_context.ts";
import type { ToolDescription, ToolKind, ToolRunReport } from "../protocol/operations.ts";
import type { ServerMessage } from "../protocol/server.ts";
import type { ImageRef } from "../protocol/types.ts";
import { toolLimitsFrom } from "../tools/dispatch.ts";
import { runToolUse, type ToolExecution } from "../tools/execute.ts";
import { ALL_TOOLS, renderedTools, toolTemplateVars } from "../tools/registry.ts";
import {
  CompiledToolSchema,
  compileToolSchema,
  type ToolSchemas,
} from "../tools/validate.ts";
import { Texts } from "../texts/texts.ts";
import { invalidRequest } from "./errors.ts";
import type { Args } from "./navigation.ts";
import type { OperationInput } from "../operations/types.ts";

export interface McpSchemaView {
  full_name: string;
  description?: string;
  input_schema: Record<string, unknown>;
}

export interface RunToolContext {
  config: LoadedConfig;
  dataDir: string;
  tools: (charName: string, turn: ToolTurn) => ToolContextDeps;
  mcpTools: () => readonly McpSchemaView[];
  now?: () => string;
  newMessageId?: () => string;
  signal?: AbortSignal;
  emit?: (message: ServerMessage) => void;
}

export interface RunToolRequest {
  tool: string;
  input: Record<string, unknown>;
  pairs: Record<string, string>;
  raw: boolean;
}

export interface ResolvedTool {
  kind: ToolKind;
  schema: CompiledToolSchema | undefined;
  enabled: boolean;
}

export function parseRunToolArgs(args: Args): RunToolRequest {
  const tool = args["tool"];
  if (typeof tool !== "string" || tool.trim() === "") {
    throw invalidRequest("run_tool needs a `tool` name");
  }

  const input = args["input"];
  if (input !== undefined && !isPlainObject(input)) {
    throw invalidRequest("run_tool `input` must be a JSON object");
  }

  const pairs = args["pairs"];
  if (pairs !== undefined && !isPlainObject(pairs)) {
    throw invalidRequest("run_tool `pairs` must be an object of strings");
  }
  const stringPairs: Record<string, string> = {};
  for (const [key, value] of Object.entries(pairs ?? {})) {
    if (typeof value !== "string") {
      throw invalidRequest(`run_tool \`pairs.${key}\` must be a string`);
    }
    stringPairs[key] = value;
  }

  return {
    tool: tool.trim(),
    input: input === undefined ? {} : { ...input },
    pairs: stringPairs,
    raw: args["raw"] === true,
  };
}

export function resolveTool(
  name: string,
  config: LoadedConfig,
  mcpTools: readonly McpSchemaView[],
): ResolvedTool {
  const cfg = config.app.tools;

  if (name.startsWith("mcp__")) {
    const def = mcpTools.find((t) => t.full_name === name);
    if (def === undefined) {
      throw invalidRequest(unknownMcpTool(name, mcpTools));
    }
    return {
      kind: "mcp",
      schema: compileToolSchema(name, def.input_schema),
      enabled: toolEnabled(cfg, name),
    };
  }

  const def = ALL_TOOLS.find((t) => t.name === name);
  if (def === undefined) {
    throw invalidRequest(unknownBuiltin(name));
  }
  return {
    kind: "builtin",
    schema: compileToolSchema(name, def.parameters),
    enabled: toolEnabled(cfg, name),
  };
}

export function coercePairs(
  pairs: Record<string, string>,
  schema: CompiledToolSchema | Record<string, unknown> | undefined,
): Record<string, unknown> {
  const document = schema instanceof CompiledToolSchema ? schema.schema : schema;
  const properties = isPlainObject(document?.["properties"]) ? document["properties"] : {};
  const out: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(pairs)) {
    const declared = properties[key];
    const type = isPlainObject(declared) ? declared["type"] : undefined;
    out[key] = coerceValue(key, value, typeof type === "string" ? type : undefined);
  }
  return out;
}

function coerceValue(key: string, value: string, type: string | undefined): unknown {
  switch (type) {
    case "integer":
    case "number": {
      const parsed = Number(value);
      if (value.trim() === "" || Number.isNaN(parsed)) {
        throw invalidRequest(`\`${key}\` takes a number, and '${value}' is not one`);
      }
      return parsed;
    }
    case "boolean": {
      const lowered = value.trim().toLowerCase();
      if (["true", "yes", "on", "1"].includes(lowered)) return true;
      if (["false", "no", "off", "0"].includes(lowered)) return false;
      throw invalidRequest(`\`${key}\` takes true or false, and '${value}' is neither`);
    }
    case "array":
    case "object": {
      try {
        return JSON.parse(value);
      } catch {
        throw invalidRequest(
          `\`${key}\` takes a JSON ${type}; '${value}' did not parse. ` +
            `Pass the whole payload with --json instead.`,
        );
      }
    }
    default:
      return value;
  }
}

export function describeTool(character: string, ctx: RunToolContext, args: OperationInput<"run_tool">): ToolDescription {
  const { tool } = parseRunToolArgs(args);
  const cfg = ctx.config.app.tools;
  const vars = toolTemplateVars(cfg, character, resolveDisplayName(ctx.config.app.chat));
  const texts = Texts.of(ctx.config);
  const seen = (kind: ToolKind, enabled: boolean, description: string, schema: Record<string, unknown>): ToolDescription => ({
    mode: "tool_definition",
    tool,
    kind,
    enabled,
    description,
    input_schema: schema,
  });

  if (tool.startsWith("mcp__")) {
    const mcpTools = ctx.mcpTools();
    const def = mcpTools.find((t) => t.full_name === tool);
    if (def === undefined) throw invalidRequest(unknownMcpTool(tool, mcpTools));
    return seen(
      "mcp",
      toolEnabled(cfg, tool),
      def.description ?? "",
      compileToolSchema(tool, def.input_schema).schema,
    );
  }

  const [def] = renderedTools(texts, ALL_TOOLS.filter((t) => t.name === tool), Object.fromEntries(vars));
  if (def === undefined) throw invalidRequest(unknownBuiltin(tool));
  return seen("builtin", toolEnabled(cfg, tool), def.description, compileToolSchema(tool, def.input_schema).schema);
}

export async function runTool(
  character: string,
  ctx: RunToolContext,
  args: OperationInput<"run_tool">,
): Promise<ToolRunReport> {
  const request = parseRunToolArgs(args);
  const resolved = resolveTool(request.tool, ctx.config, ctx.mcpTools());
  const input = { ...request.input, ...coercePairs(request.pairs, resolved.schema) };

  const frames: ServerMessage[] = [];
  const send = (message: ServerMessage): void => {
    if (message.type === "tool_call" || message.type === "tool_result" || message.type === "send_image") frames.push(message);
    ctx.emit?.(message);
  };
  const now = ctx.now ?? (() => new Date().toISOString());
  const newMessageId = ctx.newMessageId ?? (() => `m_${crypto.randomUUID()}`);

  const signal = ctx.signal ?? new AbortController().signal;
  signal.throwIfAborted();

  const turn: ToolTurn = {
    send,
    now,
    newMessageId,
    signal,
  };

  const toolContext = await buildToolContext(
    ctx.config,
    ctx.dataDir,
    character,
    ctx.tools(character, turn),
  );

  signal.throwIfAborted();

  const exec: ToolExecution = {
    sendDirect: send,
    ctx: { ...toolContext, signal },
    limits: toolLimitsFrom(ctx.config.app.tools),
    now,
    newMessageId,
    ...(resolved.schema === undefined
      ? {}
      : { schemas: new Map([[request.tool, resolved.schema]]) satisfies ToolSchemas }),
  };

  const run = await runToolUse({ id: `debug_${crypto.randomUUID()}`, name: request.tool, input }, exec);
  const output = run.output;
  const images = toolRunImages(frames);

  return {
    tool: request.tool,
    character,
    kind: resolved.kind,
    enabled: resolved.enabled,
    input,
    ok: !run.isError,
    rejected: run.rejected,
    duration_ms: run.durationMs,
    output,
    truncated: run.window?.truncated ?? false,
    result_chars: run.window?.originalChars ?? Array.from(run.raw).length,
    raw: request.raw ? run.raw : null,
    ...(images.length === 0 ? {} : { images }),
  };
}

export function toolRunImages(frames: readonly ServerMessage[]): ImageRef[] {
  const images = new Map<string, ImageRef>();
  for (const frame of frames) {
    if (frame.type === "send_image") {
      images.set(frame.path, { path: frame.path, caption: frame.caption ?? images.get(frame.path)?.caption ?? null, data: frame.data ?? images.get(frame.path)?.data ?? null });
    } else if (frame.type === "tool_result") {
      for (const image of frame.images ?? []) {
        const original = images.get(image.path);
        images.set(image.path, { ...image, caption: original?.caption ?? image.caption ?? null, data: original?.data ?? image.data ?? null });
      }
    }
  }
  return [...images.values()];
}

function unknownBuiltin(name: string): string {
  const now = TOOLS_NOW_IN_THE_SHELL.get(name);
  if (now !== undefined) return `Shore no longer has the tool '${name}'. With bash on, a character uses ${now.replaceAll("`", "")} instead.`;
  return (
    `There is no tool named '${name}'. Built-in tools: ` +
    `${ALL_TOOLS.map((t) => t.name).join(", ")}. ` +
    `MCP tools are called as mcp__<server>__<tool>.`
  );
}

function unknownMcpTool(name: string, mcpTools: readonly McpSchemaView[]): string {
  return mcpTools.length === 0
    ? `No MCP tools are connected, so ${name} does not exist`
    : `There is no MCP tool named '${name}'. Connected: ` +
        mcpTools.map((t) => t.full_name).join(", ");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
