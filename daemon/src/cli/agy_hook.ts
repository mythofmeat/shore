import { AGY_HOOK_COMMAND } from "../llm/providers/agy_hooks.ts";
import { text, type CommandSpec } from "./spec.ts";

export const AGY_HOOK: CommandSpec = {
  name: AGY_HOOK_COMMAND,
  about: "Forward an agy hook request to the daemon",
  more: "Invoked by agy before and after character commands and file reads. Posts standard input to URL and prints the daemon's response.",
  hidden: true,
  args: [{ name: "URL", help: "Daemon hook endpoint URL" }],
  run: async (invocation) => {
    const { terminal } = invocation;
    const question = await terminal.readInput();
    let response: Response;
    try {
      response = await fetch(text(invocation, "url") ?? "", { method: "POST", headers: { "content-type": "application/json" }, body: question });
    } catch (error) {
      throw new Error(`failed to reach Shore: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!response.ok) throw new Error(`Shore rejected hook request (HTTP ${String(response.status)})`);
    terminal.out(await response.text());
  },
};
