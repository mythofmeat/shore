import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDaemon } from "../../src/daemon/run.ts";
import { threadDocument } from "../../src/config/dirs.ts";
import { writeDocument } from "../../src/storage/documents.ts";
import { AgyProvider } from "../../src/llm/providers/agy.ts";
import type { SidecarProvider } from "../../src/llm/types.ts";
import { signAgyIn, standInAgy } from "../support/agy_logins.ts";
import { seedDiagnosticFixture } from "../support/diagnostic_fixture.ts";
import { restoreTestEnv, setTestEnv } from "../support/env.ts";
import { cacheFixture, seedArchivedSegment, seedOldChatLogSearch } from "../support/memory_fixture.ts";
import { answerPricingCatalogsWithNoModels } from "../support/pricing_catalogs.ts";
import { seedUsageFixture, USAGE_FIXTURE_CONFIG } from "../support/usage_fixture.ts";
import { seedWakes } from "../support/wake_fixture.ts";
import { sizedImage } from "../support/sized_image.ts";
import { SQUARE_WEBM_16X16_ONE_SECOND, STRIP_WEBM_64X16_ONE_SECOND } from "../support/tiny_videos.ts";
import { PROMPT_LIST_TOML } from "../support/prompt_list.ts";
import { PasswordStore } from "../../src/web/password.ts";
import { base64Bytes } from "../../src/util/base64.ts";

const WAV_HEADER_30_SECONDS = String.raw`RIFF\xa4\xa9\x03\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x40\x1f\x00\x00\x40\x1f\x00\x00\x01\x00\x08\x00data\x80\xa9\x03\x00`;

answerPricingCatalogsWithNoModels();
const root = await mkdtemp(join(tmpdir(), "shore-gui-test-"));
const agy = process.env["SHORE_BROWSER_AGY"] === "true" ? standInAgy(join(root, "agy"), { turns: [{ steps: [{ text: "Still thinking" }, { hold: true }] }] }) : undefined;
if (agy !== undefined) {
  signAgyIn(agy.home, "ada@example.com");
  agy.usage.set("ada@example.com", { code: 0, out: `Gemini Models\tWeekly Limit Remaining\t45%\t${new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString()}\n`, err: "" });
}
await mkdir(join(root, "config"));
const configPath = join(root, "config", "shore.toml");
setTestEnv("SHORE_BROWSER_DISCOVERY_KEY", "private-discovery-fixture-key");
const discovery = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
  if (request.headers.get("authorization") !== "Bearer private-discovery-fixture-key") return new Response("Wrong fixture key", { status: 401 });
  if (new URL(request.url).pathname === "/v1/models") return Response.json({ data: [
    { id: "vendor/visible", name: "Visible test model", context_length: 64000, max_output_tokens: 4096, supported_parameters: ["tools", "reasoning"] },
    { id: "vendor/hidden", name: "Hidden test model" },
  ] });
  return new Response("Fixture discovery unavailable", { status: 503 });
} });
await writeFile(configPath, `[chat]
model = ${agy === undefined ? '"anthropic:claude-opus-4-8"' : '"agy:gemini-4-hydrogen"'}
[tools]
enabled = ${JSON.stringify(process.env["SHORE_BROWSER_MEDIA_FIXTURE"] === "true" ? ["bash", "read", "mcp__tool_fixture__three_images"] : ["bash", "chat_logs"])}
[tools.bash]
max_result_chars = 1024
[mcp.tool_fixture]
command = ${JSON.stringify(process.execPath)}
args = ["run", ${JSON.stringify(join(import.meta.dir, "../support/mcp_tool_fixture.ts"))}]
[chat."anthropic:fast-fixture"]
max_output_tokens = 4096
max_context_tokens = 24000
[chat."openrouter:vendor-fixture"]
max_output_tokens = 4096
[providers.anthropic]
api_key_env = "SHORE_BROWSER_KEY"
discover = false
[providers.openrouter]
api_key_env = "SHORE_BROWSER_UNSET_KEY"
discover = false
[providers.fixture]
sdk = "openai"
base_url = "${discovery.url.href}v1"
api_key_env = "SHORE_BROWSER_DISCOVERY_KEY"
discover = true
ignore_models = ["vendor/hidden"]
[providers.broken]
sdk = "openai"
base_url = "${discovery.url.href}broken"
api_key_env = "SHORE_BROWSER_DISCOVERY_KEY"
discover = true
[wakes]
enabled = true
[providers.off]
enabled = false
${agy === undefined ? "" : "[providers.agy]\ndiscover = false"}
[daemon.web]
enabled = true
bind_addr = ${JSON.stringify(process.env["SHORE_BROWSER_WEB_BIND"] ?? "127.0.0.1:0")}
${process.env["SHORE_BROWSER_USAGE_SEED"] === "true" ? USAGE_FIXTURE_CONFIG : ""}
${process.env["SHORE_BROWSER_CALM_BUDGET"] === "true" ? '[[budgets]]\nname = "Quiet"\nperiod = "month"\ncost_usd = 10\nwarn_fractions = [0.5]\ncharacter = "quiet"\n' : ""}
${PROMPT_LIST_TOML}`);
const PICTURE = (await sizedImage(48, 32)).toString("base64");
let generation = 0;
const answered = new Set<string>();
const handoverWanted = Promise.withResolvers<void>();
const provider: SidecarProvider = {
  async *stream(request, signal) {
    generation += 1;
    const question = request.messages.findLast((message) => message.role === "user")?.content.filter((block) => block.type === "text").map((block) => block.text).join(" ") ?? "";
    if (question.includes("fail this reply")) throw Object.assign(new Error("Fixture reply failure"), { status: 400 });
    yield { type: "start", model: request.model };
    yield { type: "thinking", text: "Considering the question" };
    if (question.includes("signed thinking fixture")) {
      yield { type: "text", text: "Thought through: signed thinking fixture" };
      yield {
        type: "done", content: "Thought through: signed thinking fixture", finish_reason: "end_turn", usage: { input_tokens: 4, output_tokens: 2, cache_read_tokens: 0, cache_creation_tokens: 0 }, timing: { total_ms: 1, time_to_first_token_ms: 1 },
        content_blocks: [{ type: "thinking", thinking: "Considering the question", signature: "fixture-signature" }, { type: "text", text: "Thought through: signed thinking fixture" }],
      };
      return;
    }
    if (question.includes("long live preview fixture")) {
      yield { type: "text", text: "x".repeat(1024 * 1024) + "LIVE_PREVIEW_TAIL" };
      await new Promise<void>((resolve) => { if (signal?.aborted) resolve(); else signal?.addEventListener("abort", () => resolve(), { once: true }); });
      return;
    }
    const omittedImages = request.messages.at(-1)?.content.some((block) => block.type === "tool_result" && block.tool_use_id === "omitted-images") === true;
    if (question.includes("show omitted image fixture") || omittedImages) {
      if (!omittedImages) {
        yield { type: "tool_use", id: "omitted-images", name: "mcp__tool_fixture__three_images", input: {} };
        yield { type: "done", content: "", finish_reason: "tool_use", usage: { input_tokens: 4, output_tokens: 2, cache_read_tokens: 0, cache_creation_tokens: 0 }, timing: { total_ms: 1, time_to_first_token_ms: 1 } };
      } else {
        yield { type: "text", text: "Three original images returned; only two went to the model." };
        yield { type: "done", content: "Three original images returned; only two went to the model.", finish_reason: "end_turn", usage: { input_tokens: 4, output_tokens: 2, cache_read_tokens: 0, cache_creation_tokens: 0 }, timing: { total_ms: 1, time_to_first_token_ms: 1 } };
      }
      return;
    }
    const galleryRead = request.messages.at(-1)?.content.some((block) => block.type === "tool_result" && block.tool_use_id === "gallery-read-image") === true;
    if (question.includes("show gallery image fixture") || galleryRead) {
      if (!galleryRead) {
        yield { type: "tool_use", id: "gallery-read-image", name: "read", input: { file_path: "tool-image.png" } };
        yield { type: "done", content: "", finish_reason: "tool_use", usage: { input_tokens: 4, output_tokens: 2, cache_read_tokens: 0, cache_creation_tokens: 0 }, timing: { total_ms: 1, time_to_first_token_ms: 1 } };
      } else {
        yield { type: "text", text: "Tool image ready" };
        await new Promise<void>((resolve) => { if (signal?.aborted) resolve(); else signal?.addEventListener("abort", () => resolve(), { once: true }); });
      }
      return;
    }
    if (question.includes("cut off command fixture")) {
      const script = ["cat > build.py <<'EOF'", ...Array.from({ length: 40 }, (_, line) => `print("step ${String(line + 1)}")`)].join("\n");
      const written = JSON.stringify({ command: script }).slice(0, -2);
      yield { type: "text", text: "Building it now." };
      yield { type: "tool_input", id: "cut-off", name: "bash", text: "" };
      for (let at = 0; at < written.length; at += 24) {
        yield { type: "tool_input", id: "cut-off", name: "bash", text: written.slice(at, at + 24) };
        await Bun.sleep(40);
      }
      throw Object.assign(new Error("Fixture refusal"), { status: 400 });
    }
    const looped = request.messages.at(-1)?.content.flatMap((block) => block.type === "tool_result" && block.tool_use_id.startsWith("loop-") ? [block.tool_use_id] : []) ?? [];
    if (question.includes("tool loop fixture") || looped.length > 0) {
      const asked = request.messages.findLast((message) => message.role === "user" && message.content.some((block) => block.type === "text"))?.content.filter((block) => block.type === "text").map((block) => block.text).join(" ") ?? "";
      const usage = { input_tokens: 4, output_tokens: 2, cache_read_tokens: 0, cache_creation_tokens: 0 };
      if (!looped.includes("loop-2")) {
        const id = looped.includes("loop-1") ? "loop-2" : "loop-1";
        yield { type: "tool_use", id, name: "bash", input: { command: `echo ${id}` } };
        yield { type: "done", content: "", finish_reason: "tool_use", usage, timing: { total_ms: 1, time_to_first_token_ms: 1 } };
        return;
      }
      yield { type: "text", text: "Found both notes." };
      if (asked.includes("hold")) {
        await new Promise<void>((resolve) => { if (signal?.aborted) resolve(); else signal?.addEventListener("abort", () => resolve(), { once: true }); });
        return;
      }
      yield { type: "done", content: "Found both notes.", finish_reason: "end_turn", usage, timing: { total_ms: 1, time_to_first_token_ms: 1 } };
      return;
    }
    const noted = request.messages.at(-1)?.content.flatMap((block) => block.type === "tool_result" && block.tool_use_id.startsWith("note-") ? [block] : []) ?? [];
    if (question.includes("workspace note fixture") || noted.length > 0) {
      const usage = { input_tokens: 4, output_tokens: 2, cache_read_tokens: 0, cache_creation_tokens: 0 };
      const result = noted[0];
      if (result === undefined) {
        yield { type: "tool_use", id: `note-${String(generation)}`, name: "bash", input: { command: `echo "SEEN[$(ls notes 2>/dev/null | tr '\\n' ' ')]"; mkdir -p notes; echo hi > notes/reply-${String(generation)}.md` } };
        yield { type: "done", content: "", finish_reason: "tool_use", usage, timing: { total_ms: 1, time_to_first_token_ms: 1 } };
        return;
      }
      const output = typeof result.content === "string" ? result.content : result.content.map((block) => block.type === "text" ? block.text : "").join("");
      const text = `Before ${result.tool_use_id} the notes were [${(/SEEN\[([^\]]*)\]/.exec(output)?.[1] ?? "?").trim()}]`;
      yield { type: "text", text };
      yield { type: "done", content: text, finish_reason: "end_turn", usage, timing: { total_ms: 1, time_to_first_token_ms: 1 } };
      return;
    }
    const drawn = request.messages.at(-1)?.content.some((block) => block.type === "tool_result" && block.tool_use_id === "draw-picture") === true;
    if (question.includes("send picture fixture") || drawn) {
      const usage = { input_tokens: 4, output_tokens: 2, cache_read_tokens: 0, cache_creation_tokens: 0 };
      if (!drawn) {
        yield { type: "tool_use", id: "draw-picture", name: "bash", input: { command: `mkdir -p art && echo ${PICTURE} | base64 -d > art/lighthouse.png` } };
        yield { type: "done", content: "", finish_reason: "tool_use", usage, timing: { total_ms: 1, time_to_first_token_ms: 1 } };
        return;
      }
      const text = "I drew this while you slept\n\n![[lighthouse]]\n\nand this one ![[missing-one]] went astray";
      yield { type: "text", text };
      yield { type: "done", content: text, finish_reason: "end_turn", usage, timing: { total_ms: 1, time_to_first_token_ms: 1 } };
      return;
    }
    const filmed = request.messages.at(-1)?.content.some((block) => block.type === "tool_result" && block.tool_use_id === "film-loops") === true;
    if (question.includes("send video fixture") || filmed) {
      const usage = { input_tokens: 4, output_tokens: 2, cache_read_tokens: 0, cache_creation_tokens: 0 };
      if (!filmed) {
        yield { type: "tool_use", id: "film-loops", name: "bash", input: { command: `mkdir -p art && echo ${SQUARE_WEBM_16X16_ONE_SECOND} | base64 -d > art/square.webm && echo ${STRIP_WEBM_64X16_ONE_SECOND} | base64 -d > art/strip.webm` } };
        yield { type: "done", content: "", finish_reason: "tool_use", usage, timing: { total_ms: 1, time_to_first_token_ms: 1 } };
        return;
      }
      const text = "Two loops from the send video fixture\n\n![[square.webm]]\n\n![[strip.webm]]";
      yield { type: "text", text };
      yield { type: "done", content: text, finish_reason: "end_turn", usage, timing: { total_ms: 1, time_to_first_token_ms: 1 } };
      return;
    }
    const recorded = request.messages.at(-1)?.content.some((block) => block.type === "tool_result" && block.tool_use_id === "record-song") === true;
    if (question.includes("send audio fixture") || recorded) {
      const usage = { input_tokens: 4, output_tokens: 2, cache_read_tokens: 0, cache_creation_tokens: 0 };
      if (!recorded) {
        yield { type: "tool_use", id: "record-song", name: "bash", input: { command: `mkdir -p art && printf '${WAV_HEADER_30_SECONDS}' > art/song.wav && head -c 240000 /dev/zero | tr '\\0' '\\200' >> art/song.wav && printf OggS > art/broken.ogg` } };
        yield { type: "done", content: "", finish_reason: "tool_use", usage, timing: { total_ms: 1, time_to_first_token_ms: 1 } };
        return;
      }
      const text = "A song from the send audio fixture\n\n![a rather long name for a song of thirty quiet seconds](art/song.wav)\n\nand ![[broken.ogg]] went astray";
      yield { type: "text", text };
      yield { type: "done", content: text, finish_reason: "end_turn", usage, timing: { total_ms: 1, time_to_first_token_ms: 1 } };
      return;
    }
    if (question.includes("name the pictures sent")) {
      const pictures = request.messages.findLast((message) => message.role === "user")?.content.flatMap((block) => block.type === "image" ? [`${block.source.media_type} under ${String(Math.ceil(base64Bytes(block.source.data) / 1024))} KiB`] : []) ?? [];
      const text = `Asked to name the pictures sent: ${pictures.join(", ")}`;
      yield { type: "text", text };
      yield { type: "done", content: text, finish_reason: "end_turn", usage: { input_tokens: 4, output_tokens: 2, cache_read_tokens: 0, cache_creation_tokens: 0 }, timing: { total_ms: 1, time_to_first_token_ms: 1 } };
      return;
    }
    if (question.includes("hold regenerations") && answered.has(question)) {
      await new Promise<void>((resolve) => { if (signal?.aborted) resolve(); else signal?.addEventListener("abort", () => resolve(), { once: true }); });
      return;
    }
    answered.add(question);
    if (question.includes("hold this request")) {
      await new Promise<void>((resolve) => { if (signal?.aborted) resolve(); else signal?.addEventListener("abort", () => resolve(), { once: true }); });
      return;
    }
    if (question.includes("finish the handover")) handoverWanted.resolve();
    if (request.context?.call_type === "compaction") {
      const focus = /asked this handover to focus on: (.*)/.exec(question)?.[1];
      if (focus?.includes("wait to be told") === true) await handoverWanted.promise;
      const text = `<label>The lamp was lit</label>\n<handover>\nThey lit **the lamp**.${focus === undefined ? "" : ` Above all: ${focus}`}\n</handover>`;
      yield { type: "text", text };
      yield { type: "done", content: text, finish_reason: "end_turn", usage: { input_tokens: 4, output_tokens: 2, cache_read_tokens: 0, cache_creation_tokens: 0 }, timing: { total_ms: 1, time_to_first_token_ms: 1 } };
      return;
    }
    const titling = request.context?.call_type === "label" && question.includes("Write a short sidebar title for it");
    const conversation = request.messages.findLast((message) => message.role === "user")?.content.find((block) => block.type === "text");
    const lines = (conversation?.type === "text" ? conversation.text : "").split("\n").map((line) => line.slice(line.indexOf(": ") + 2));
    const latest = question.includes("asked for a new title");
    const title = question.includes("lighthouse photos") ? "Sorting the lighthouse photos." : latest ? `Now ${lines.at(-1) ?? ""}` : lines[0] ?? "";
    const text = titling ? JSON.stringify({ title }) : `Answer ${String(generation)}: ${question}`;
    yield { type: "text", text };
    yield { type: "done", content: text, finish_reason: "end_turn", usage: { input_tokens: 4, output_tokens: 2, cache_read_tokens: 0, cache_creation_tokens: 0 }, timing: { total_ms: 1, time_to_first_token_ms: 1 } };
  },
  generate: cacheFixture,
};

try {
  const daemon = await startDaemon({ argv: ["--config", configPath], env: {
    XDG_CONFIG_HOME: join(root, "config-home"), XDG_DATA_HOME: join(root, "data"), XDG_CACHE_HOME: join(root, "cache"), XDG_RUNTIME_DIR: join(root, "runtime"),
    SHORE_BROWSER_KEY: "test-key",
  }, providers: { anthropic: provider, ...(agy === undefined ? {} : { agy: new AgyProvider({ connection: agy.connection, contextSize: () => {} }) }) }, instancesPath: join(root, "instances.json"), watchConfig: false, autoDiscovery: false });
  await new PasswordStore(daemon.runtime.registry.globalConfig().dirs.data).choose("browser test password");
  seedDiagnosticFixture(daemon.runtime, "nova");
  if (process.env["SHORE_BROWSER_USAGE_SEED"] === "true") await seedUsageFixture(daemon.runtime);
  seedArchivedSegment(daemon.runtime, "recovery");
  await seedOldChatLogSearch(daemon.runtime, "recovery");
  if (process.env["SHORE_BROWSER_WAKE_SEED"] === "true") await seedWakes(daemon.runtime, "willow");
  writeDocument(threadDocument(daemon.runtime.registry.globalConfig().dirs.data, "stray", "main", "reply_running.json"), JSON.stringify({ instance: "an earlier daemon" }));
  process.once("SIGTERM", () => { daemon.stop(); });
  process.once("SIGINT", () => { daemon.stop(); });
  if (daemon.web === undefined) throw new Error("Browser fixture did not start its web listener");
  console.log(`SHORE_BROWSER_READY ${daemon.web.origin}`);
  await daemon.done;
} finally {
  await discovery.stop(true);
  restoreTestEnv();
  await rm(root, { recursive: true, force: true });
}
