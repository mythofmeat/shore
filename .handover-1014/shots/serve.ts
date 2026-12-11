import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const DAEMON = process.env["SHOTS_DAEMON"] ?? "";
if (DAEMON === "") throw new Error("SHOTS_DAEMON must name the daemon folder");
const { startDaemon } = await import(join(DAEMON, "src/daemon/run.ts"));
const { PasswordStore } = await import(join(DAEMON, "src/web/password.ts"));
const { eventsForResponse } = await import(join(DAEMON, "tests/support/stream.ts"));
const { selfCall } = await import(join(DAEMON, "tests/support/self.ts"));
const { answerPricingCatalogsWithNoModels } = await import(join(DAEMON, "tests/support/pricing_catalogs.ts"));
const { PROMPT_LIST_TOML } = await import(join(DAEMON, "tests/support/prompt_list.ts"));

answerPricingCatalogsWithNoModels();
const here = dirname(new URL(import.meta.url).pathname);
const root = await mkdtemp(join(here, "run-"));
const config = join(root, "config");
const workspace = join(config, "characters", "Mira", "workspace");
await mkdir(workspace, { recursive: true });

async function put(path: string, settings: readonly string[], text: string): Promise<void> {
  await mkdir(dirname(join(workspace, path)), { recursive: true });
  await writeFile(join(workspace, path), ["---", "scheduled:", ...settings.map((line) => `  ${line}`), "---", text, ""].join("\n"));
}

await writeFile(join(workspace, "SOUL.md"), "Mira keeps the lighthouse log.\n");
await writeFile(join(workspace, "inbox.txt"), "2 new letters: the harbour office, and Tomas about the lamp oil\n");
await put("mail.md", ["every: 30m", "check: cat inbox.txt", "cooldown: 2h"], "Read the new mail. Answer what needs an answer today, and tell me only about what can't wait.");
await put("morning.md", ["at: 08:00", "thread: garden", "between: 07:00-10:00"], "Look at the forecast and say whether the beds need covering tonight.");
await put("notes/digest.md", ["at: Mon,Thu 09:30", "thread: reading", "limit: 45m"], "Gather what was saved to read this week and write the digest.");
await put("tide.md", ["every: 6h"], "Look up the tide table and write tomorrow's times in the log.");
await put("watering.md", ["every: 2d", "thread: garden"], "Say which beds are due for water.");
await put("notes/backups.md", ["every: 1d", "check: ls notes", "wake: false"], "");
await put("broken.md", ["every: soon"], "Never mind.");

const configPath = join(config, "shore.toml");
await writeFile(configPath, `[chat]
model = "anthropic:claude-opus-4-8"
display_name = "User"
max_retries = 0
[tools]
enabled = ["bash", "read"]
[triggers]
enabled = true
[compaction]
enabled = false
[providers.anthropic]
api_key_env = "SHOTS_KEY"
discover = false
[daemon.web]
enabled = true
bind_addr = "127.0.0.1:0"
${PROMPT_LIST_TOML}`);

type Request = { model: string; context?: { call_type: string }; messages: { role: string; content: { type: string; text?: string; tool_use_id?: string }[] }[] };
const usage = { input_tokens: 1200, output_tokens: 180, cache_read_tokens: 0, cache_creation_tokens: 0 };
const respond = (request: Request, blocks: { type: string; [key: string]: unknown }[]) => ({
  model: request.model,
  content: blocks.flatMap((block) => block.type === "text" ? [String(block["text"])] : []).join(""),
  content_blocks: blocks,
  finish_reason: blocks.some((block) => block.type === "tool_use") ? "tool_use" : "end_turn",
  usage, timing: { total_ms: 900, time_to_first_token_ms: 300 },
});
const textOf = (request: Request): string => request.messages.flatMap((message) => message.content.flatMap((block) => block.type === "text" ? [block.text ?? ""] : [])).join("\n");
const cutOff = async (signal: AbortSignal | undefined): Promise<never> => await new Promise<never>((_resolve, reject) => {
  const end = () => reject(new DOMException("The operation was aborted.", "AbortError"));
  if (signal?.aborted === true) end(); else signal?.addEventListener("abort", end, { once: true });
});
const tomorrow = (): string => {
  const day = new Date(Date.now() + 24 * 3_600_000);
  return `${String(day.getFullYear())}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
};
let calls = 0;
const provider = {
  generate: async (request: Request) => respond(request, [{ type: "text", text: "ok" }]),
  async *stream(request: Request, signal?: AbortSignal) {
    calls += 1;
    const id = `call-${String(calls)}`;
    const said = textOf(request);
    const resultsIn = request.messages.at(-1)?.content.some((block) => block.type === "tool_result") === true;
    if (request.context?.call_type.startsWith("wake") === true) {
      if (said.includes('schedule "tide"')) throw Object.assign(new Error("Overloaded"), { status: 529 });
      if (said.includes('schedule "digest"')) {
        if (!resultsIn) { yield* eventsForResponse(respond(request, [selfCall(`${id}-send`, "send", "Halfway through the digest: four pieces so far, the long one on tide mills is the keeper."), { type: "tool_use", id: `${id}-read`, name: "read", input: { file_path: "SOUL.md" } }])); return; }
        await cutOff(signal);
      }
      if (said.includes('schedule "mail"')) {
        if (!resultsIn) { yield* eventsForResponse(respond(request, [selfCall(`${id}-send`, "send", "Two letters came in. The harbour office wants the lamp hours by Friday, so I drafted the reply for you to read. Tomas can wait."), { type: "tool_use", id: `${id}-read`, name: "read", input: { file_path: "inbox.txt" } }, { type: "tool_use", id: `${id}-ls`, name: "bash", input: { command: "ls" } }])); return; }
        yield* eventsForResponse(respond(request, [{ type: "text", text: "Done with the mail." }])); return;
      }
      if (!resultsIn) { yield* eventsForResponse(respond(request, [{ type: "tool_use", id: `${id}-read`, name: "read", input: { file_path: "SOUL.md" } }])); return; }
      yield* eventsForResponse(respond(request, [{ type: "text", text: "Nothing to tell." }])); return;
    }
    const question = request.messages.findLast((message) => message.role === "user" && message.content.some((block) => block.type === "text"))?.content.flatMap((block) => block.type === "text" ? [block.text ?? ""] : []).join(" ") ?? "";
    if (question.includes("interview") && !resultsIn) { yield* eventsForResponse(respond(request, [selfCall(`${id}-wake`, "wake", "--when", `${tomorrow()} 14:00`, "Ask how the interview went, and whether they said when they would decide.")])); return; }
    if (question.includes("kettle") && !resultsIn) { yield* eventsForResponse(respond(request, [selfCall(`${id}-wake`, "wake", "--when", `${tomorrow()} 07:30`, "--to", "garden", "Check whether the frost took the seedlings.")])); return; }
    yield* eventsForResponse(respond(request, [{ type: "text", text: resultsIn ? "I'll come back to it then." : "All right." }]));
  },
};

const daemon = await startDaemon({ argv: ["--config", configPath], env: {
  XDG_CONFIG_HOME: join(root, "config-home"), XDG_DATA_HOME: join(root, "data"), XDG_CACHE_HOME: join(root, "cache"), XDG_RUNTIME_DIR: join(root, "runtime"),
  SHOTS_KEY: "test-key", PATH: process.env["PATH"] ?? "", HOME: join(root, "home"),
}, providers: { anthropic: provider }, instancesPath: join(root, "instances.json"), watchConfig: false, autoDiscovery: false });
await new PasswordStore(daemon.runtime.registry.globalConfig().dirs.data).choose("browser test password");
const done = async () => { daemon.stop(); };
process.once("SIGTERM", () => { void done(); });
process.once("SIGINT", () => { void done(); });
if (daemon.web === undefined) throw new Error("no web listener");
console.log(`SHOTS_READY ${daemon.web.origin} ${root}`);
await daemon.done;
await rm(root, { recursive: true, force: true });
