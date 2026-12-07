import type { BashResult } from "./bash.ts";
import { payloadText } from "./media.ts";
import type { Texts } from "../texts/texts.ts";

function oneLine(value: string): string {
  return value.replace(/\r/g, "\\r").replace(/\n/g, "\\n").replace(/\t/g, "\\t");
}

export function formatToolOutput(texts: Texts, name: string, value: unknown): string {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return payloadText(value);
  switch (name) {
    case "bash": {
      const result = value as BashResult;
      return texts.render("output_bash", {
        code: result.exit_code === null ? undefined : String(result.exit_code),
        workdir: oneLine(result.workdir),
        printed: result.stdout === "" ? undefined : "yes",
        stdout: result.stdout.replace(/\n$/, ""),
        stderr: result.stderr === "" ? undefined : texts.render("tool_stderr", { stderr: result.stderr.replace(/\n$/, "") }),
        reload: result.prompt_files_changed.length > 0 ? texts.render("prompt_reload", { files: result.prompt_files_changed.join(", ") }) : undefined,
      }) ?? "";
    }
    default:
      return payloadText(value);
  }
}
