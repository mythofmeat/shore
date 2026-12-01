import { resolve } from "node:path";

import { CLI_TEXTS } from "../llm/providers/claude_agent_injections.ts";
import type { TextEntry } from "../protocol/TextEntry.ts";
import type { TextListing } from "../protocol/TextListing.ts";
import {
  ARG_COMMON_TEXTS, ARG_TEXTS, EDIT_TEXTS, FILE_TEXTS, GUIDE_TEXTS, IMAGE_TEXTS, LOGS_TEXTS, MCP_ERROR_TEXTS, MCP_TEXTS, MESSAGE_TEXTS, MISC_TOOL_TEXTS, NAME_TEXTS, OTHER_TEXTS,
  PICTURE_SEND_TEXTS, PIN_TEXTS, READ_TEXTS, SEAL_TEXTS, SEND_TEXTS, SYSTEM_TEXTS, THREAD_FOLDER_TEXTS, THREAD_REFUSAL_TEXTS, THREADS_TOOL_TEXTS, TOOL_ARG_TEXTS, TOOL_COMMON_TEXTS,
  TOOL_OUTPUT_TEXTS, TOOL_RESULT_TEXTS, TOOL_TEXTS, TRIGGER_FILE_TEXTS, TRIGGERS_TOOL_TEXTS, VALUE_TEXTS, WAKE_TEXTS, WAKE_TOOL_TEXTS, type TextSpec,
} from "./registry.ts";
import type { SeenWordings } from "./seen.ts";
import { readTextFile, type TextsSource } from "./texts.ts";

export const TEXT_GROUPS: readonly (readonly [string, readonly TextSpec[]])[] = [
  ["Messages", MESSAGE_TEXTS],
  ["Times and lengths", VALUE_TEXTS],
  ["The system prompt", SYSTEM_TEXTS],
  ["Prompt files", PIN_TEXTS],
  ["Wakes", [...WAKE_TEXTS, ...WAKE_TOOL_TEXTS]],
  ["Threads", [...THREADS_TOOL_TEXTS, ...THREAD_REFUSAL_TEXTS, ...THREAD_FOLDER_TEXTS, ...SEAL_TEXTS]],
  ["Triggers", [...TRIGGERS_TOOL_TEXTS, ...TRIGGER_FILE_TEXTS]],
  ["Sending messages", SEND_TEXTS],
  ["Pictures", [...IMAGE_TEXTS, ...PICTURE_SEND_TEXTS, ...NAME_TEXTS]],
  ["Files and edits", [...READ_TEXTS, ...FILE_TEXTS, ...EDIT_TEXTS]],
  ["Chat logs", LOGS_TEXTS],
  ["Tool descriptions", TOOL_TEXTS],
  ["Tool results and errors", [...TOOL_RESULT_TEXTS, ...TOOL_OUTPUT_TEXTS, ...TOOL_ARG_TEXTS, ...TOOL_COMMON_TEXTS, ...ARG_TEXTS, ...ARG_COMMON_TEXTS, ...OTHER_TEXTS]],
  ["Other tools", MISC_TOOL_TEXTS],
  ["MCP servers", [...MCP_TEXTS, ...MCP_ERROR_TEXTS]],
  ["The guide", GUIDE_TEXTS],
];

const CLI_GROUP = "Written by the Claude CLI";

function change(spec: TextSpec, seen: SeenWordings | undefined): Pick<TextEntry, "changed" | "previous"> {
  if (seen === undefined) return { changed: false, previous: null };
  const previous = seen[spec.name];
  return { changed: previous !== spec.shipped, previous: previous === undefined || previous === spec.shipped ? null : previous };
}

function entry(spec: TextSpec, group: string, source: TextsSource, seen: SeenWordings | undefined): TextEntry {
  const base = {
    name: spec.name,
    place: spec.where,
    group,
    required: spec.required,
    shipped: spec.shipped,
    values: Object.entries(spec.values).map(([name, about]) => ({ name, about })),
    changed: false,
    previous: null,
  };
  const setting = source.app.texts[spec.name];
  if (setting === undefined) return { ...base, owner: "shore", wording: spec.shipped, file: null, error: null, ...change(spec, seen) };
  if (setting === false) return { ...base, owner: "off", wording: null, file: null, error: null };
  const file = resolve(source.dirs.config, setting);
  try {
    return { ...base, owner: "yours", wording: readTextFile(spec.name, file), file, error: null };
  } catch (error) {
    return { ...base, owner: "yours", wording: null, file, error: (error as Error).message };
  }
}

export function listTexts(source: TextsSource, seen: SeenWordings | undefined): TextListing {
  return {
    texts: [
      ...TEXT_GROUPS.flatMap(([group, specs]) => specs.map((spec) => entry(spec, group, source, seen))),
      ...CLI_TEXTS.map(({ name, place, wording }): TextEntry => ({ name, place, group: CLI_GROUP, owner: "cli", required: false, wording, shipped: wording, file: null, error: null, values: [], changed: false, previous: null })),
    ],
  };
}
