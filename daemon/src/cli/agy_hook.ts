import { AGY_HOOK_COMMAND } from "../llm/providers/agy_hooks.ts";
import { text, type CommandSpec } from "./spec.ts";

export const AGY_HOOK: CommandSpec = {
  name: AGY_HOOK_COMMAND,
  about: "Pass a question from one of agy's hooks to the daemon",
  more: "agy runs this before and after each command or file read of a character. It sends what it reads from standard input to URL and prints the daemon's answer.",
  hidden: true,
  args: [{ name: "URL", help: "Where the daemon takes the question" }],
  run: async (invocation) => {
    const { terminal } = invocation;
    const question = await terminal.readInput();
    let response: Response;
    try {
      response = await fetch(text(invocation, "url") ?? "", { method: "POST", headers: { "content-type": "application/json" }, body: question });
    } catch (error) {
      throw new Error(`could not reach Shore: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!response.ok) throw new Error(`Shore refused the question (${String(response.status)})`);
    terminal.out(await response.text());
  },
};
