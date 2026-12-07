import { parameterText, toolText } from "../texts/registry.ts";
import type { Texts, TextValues } from "../texts/texts.ts";
import type { ToolDefinition } from "../llm/types.ts";
import { toolPatternMatches } from "../config/app.ts";


export interface ToolDef {
  name: string;
  parameters: Record<string, unknown>;
}

export interface ToolsConfigView {
  enabled: string[];
}



export const ALL_TOOLS: readonly ToolDef[] = Object.freeze([
  {
    name: "read",
    parameters: {
      type: "object",
      properties: {
        file_path: { type: "string", minLength: 1 },
        offset: { type: "integer", minimum: 1 },
        limit: { type: "integer", minimum: 1, maximum: 2000 },
        original: { type: "boolean" },
      },
      required: ["file_path"],
      additionalProperties: false,
    },
  },
  {
    name: "bash",
    parameters: {
      type: "object",
      properties: {
        command: {
          type: "string",
          minLength: 1,
        },
        workdir: {
          type: "string",
        },
      },
      required: ["command"],
      additionalProperties: false,
    },
  },
]);

export { toolPatternMatches };

export function toolEnabled(cfg: ToolsConfigView, name: string): boolean {
  return cfg.enabled.some((t) => toolPatternMatches(t, name));
}

export function availableTools(cfg: ToolsConfigView): ToolDef[] {
  return ALL_TOOLS.filter((t) => toolEnabled(cfg, t.name));
}

export function templateVars(charName: string, userName: string): Map<string, string> {
  return new Map([
    ["char", charName],
    ["character_name", charName],
    ["user", userName],
  ]);
}

export function toolTemplateVars(cfg: ToolsConfigView, charName: string, userName: string): Map<string, string> {
  const vars = templateVars(charName, userName);
  for (const tool of availableTools(cfg)) vars.set(tool.name, tool.name);
  return vars;
}

function described(schema: Record<string, unknown>, text: string | undefined): Record<string, unknown> {
  return text === undefined ? schema : { ...schema, description: text };
}

export function renderToolSchema(texts: Texts, tool: string, parameters: Record<string, unknown>, values: TextValues): Record<string, unknown> {
  const rendered = Object.entries(parameters["properties"] as Record<string, Record<string, unknown>>).map(([name, schema]) =>
    [name, described(schema, texts.render(parameterText(tool, name), values))]);
  return { ...parameters, properties: Object.fromEntries(rendered) };
}

export function shellText(texts: Texts, values: TextValues): string | undefined {
  return texts.render("shell", { user: values["user"], char: values["char"] });
}

function description(texts: Texts, tool: string, values: TextValues): string {
  const own = texts.render(toolText(tool), values) ?? "";
  const shell = tool === "bash" ? shellText(texts, values) : undefined;
  return shell === undefined ? own : `${own}\n\n${shell}`;
}

export function renderedTools(texts: Texts, tools: readonly ToolDef[], values: TextValues): ToolDefinition[] {
  return tools.map((t) => ({
    name: t.name,
    description: description(texts, t.name, values),
    input_schema: renderToolSchema(texts, t.name, t.parameters, values),
  }));
}

export function renderToolDefs(
  texts: Texts,
  cfg: ToolsConfigView,
  charName: string,
  userName: string,
): ToolDefinition[] {
  return renderedTools(texts, availableTools(cfg), Object.fromEntries(toolTemplateVars(cfg, charName, userName)));
}

export function assembleToolSurface(
  staticDefs: readonly ToolDefinition[],
  mcpDefs: readonly ToolDefinition[],
): ToolDefinition[] {
  return [...staticDefs, ...mcpDefs];
}
