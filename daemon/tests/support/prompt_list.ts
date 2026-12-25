import { defaultAppConfig, THREAD_PROMPT_PARTS, type AppConfig, type PromptPart } from "../../src/config/app.ts";

export const PROMPT_LIST: readonly PromptPart[] = [
  { workspace: "TOOLS.md" },
  { workspace: "SOUL.md" },
  { workspace: "USER.md" },
  ...THREAD_PROMPT_PARTS.map((shore) => ({ shore })),
  { workspace: "MEMORY.md" },
  { shore: "project" },
  { shore: "shell" },
  { shore: "text_before_tools" },
];

export const PROMPT_LIST_TOML = PROMPT_LIST.map((part) => {
  const [[key, value]] = Object.entries(part) as [[string, string]];
  return `[[prompt]]\n${key} = ${JSON.stringify(value)}\n`;
}).join("\n");

export function promptedAppConfig(): AppConfig {
  return { ...defaultAppConfig(), prompt: [...PROMPT_LIST] };
}
