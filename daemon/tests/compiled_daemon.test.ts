import { beforeAll, expect, test } from "bun:test";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CLAUDE_CODE_PIN, claudeCodePlatform } from "../src/llm/providers/claude_code.ts";
import { startMockAnthropic } from "../src/testing/mock_anthropic.ts";
import { testTmp } from "./support/tmp.ts";
import { until } from "./support/until.ts";
import { PROMPT_LIST_TOML } from "./support/prompt_list.ts";
import { signedInCli } from "./support/signed_in.ts";

const DAEMON_DIR = join(import.meta.dir, "..");

let bin = "";

beforeAll(async () => {
  bin = testTmp("compiled-daemon-bin");
  await mkdir(bin, { recursive: true });
  const argv = [process.execPath, "build", "src/main.ts", "--compile", "--splitting", "--outfile", join(bin, "shore")];
  const build = Bun.spawn(argv, { cwd: DAEMON_DIR, stdin: "ignore", stdout: "ignore", stderr: "inherit" });
  const code = await build.exited;
  if (code !== 0) throw new Error(`${argv.join(" ")} exited with ${code}`);
}, 120_000);

async function cli(argv: readonly string[], env: Record<string, string>, input = ""): Promise<{ code: number; stdout: string; stderr: string }> {
  const ran = Bun.spawn([join(bin, "shore"), ...argv], { env, stdin: new TextEncoder().encode(input), stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([ran.exited, new Response(ran.stdout).text(), new Response(ran.stderr).text()]);
  return { code, stdout, stderr };
}

function withoutTimes(listing: string): string {
  return listing.replaceAll(/used \d{4}-\d{2}-\d{2} \d{2}:\d{2}/g, "used");
}

test("a compiled daemon started away from daemon/ answers through the Claude Code in its cache", async () => {
  const root = testTmp("compiled-daemon-run");
  const dirs = {
    config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"),
    runtime: join(root, "runtime"), workspace: join(root, "workspace"), claude: join(root, "claude"),
    home: join(root, "home"), cwd: join(root, "elsewhere"),
  };
  await Promise.all(Object.values(dirs).map((dir) => mkdir(dir, { recursive: true })));
  await mkdir(join(dirs.workspace, "ada"));
  await mkdir(join(dirs.config, "characters", "ada"), { recursive: true });
  await writeFile(join(dirs.workspace, "ada", "SOUL.md"), "You are Ada. Reply briefly.\n");
  await writeFile(join(dirs.claude, ".credentials.json"), JSON.stringify({
    claudeAiOauth: { accessToken: "test-access", expiresAt: Date.now() + 3_600_000, scopes: ["user:inference"], subscriptionType: "pro" },
  }));
  await mkdir(join(dirs.cache, "claude-code", CLAUDE_CODE_PIN.version), { recursive: true });
  await symlink(
    join(DAEMON_DIR, "node_modules", "@anthropic-ai", `claude-agent-sdk-${claudeCodePlatform()}`, "claude"),
    join(dirs.cache, "claude-code", CLAUDE_CODE_PIN.version, "claude"),
  );
  const mock = await startMockAnthropic({ fallback: { text: "answered by the cached Claude Code" } });
  await writeFile(join(dirs.config, "config.toml"), [
    "[providers.subscription]", 'sdk = "claude_agent"', `base_url = ${JSON.stringify(mock.url)}`,
    "[chat]", 'model = "subscription:claude-sonnet-4-6"',
    "[tools]", 'enabled = ["bash"]', "", PROMPT_LIST_TOML,
  ].join("\n"));

  const daemon = Bun.spawn([join(bin, "shore"), "daemon"], {
    cwd: dirs.cwd,
    env: {
      PATH: process.env["PATH"] ?? "", HOME: dirs.home, TZ: "UTC",
      SHORE_CONFIG_DIR: dirs.config, SHORE_DATA_DIR: dirs.data, SHORE_CACHE_DIR: dirs.cache,
      SHORE_RUNTIME_DIR: dirs.runtime, SHORE_WORKSPACE_DIR: dirs.workspace,
      SHORE_WEB_ADDR: "127.0.0.1:0", CLAUDE_CONFIG_DIR: dirs.claude,
    },
    stdin: "ignore", stdout: "ignore", stderr: "pipe",
  });
  let log = "";
  const decoder = new TextDecoder();
  const logged = (async () => {
    for await (const chunk of daemon.stderr) log += decoder.decode(chunk, { stream: true });
  })();
  try {
    await until(() => /Listening origin=\S+ address=http:\/\/\S+:\d+/.test(log), "the compiled daemon listening", 30_000);
    const address = /Listening origin=\S+ address=(http:\/\/\S+:\d+)/.exec(log)?.[1] ?? "";
    const answer = await fetch(`${address}/api/op/message?character=ada`, {
      method: "POST", body: JSON.stringify({ text: "hello there", stream: true }),
      headers: { authorization: `Bearer ${await signedInCli(address)}`, accept: "application/x-ndjson", "content-type": "application/json" },
    });
    const frames = (await answer.text()).split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line) as Record<string, unknown>);
    const rid = frames.find((frame) => frame["type"] === "request_finished")?.["rid"];

    expect(frames.find((frame) => frame["type"] === "request_finished")).toMatchObject({ outcome: "completed" });
    expect(frames.filter((frame) => frame["type"] === "error")).toEqual([]);
    const reply = frames.filter((frame) => frame["type"] === "stream_end" && frame["rid"] === rid).map((frame) => frame["content"]);
    expect(reply).toEqual(["answered by the cached Claude Code"]);
    expect(mock.requests).toHaveLength(1);

    const cliEnv = { PATH: process.env["PATH"] ?? "", HOME: dirs.home, TZ: "UTC", SHORE_CONFIG_DIR: join(root, "cli-config"), SHORE_DATA_DIR: join(root, "cli-data"), SHORE_RUNTIME_DIR: join(root, "cli-runtime"), SHORE_CACHE_DIR: join(root, "cli-cache") };
    const signed = await cli(["sign-in", address, "--name", "compiled", "--stdin"], cliEnv, "test password\n");
    expect(signed).toMatchObject({ code: 0, stderr: "" });
    expect(signed.stdout).toStartWith(`Signed in to ${address};`);
    const listed = await cli(["--addr", address, "devices"], cliEnv);
    expect(listed).toMatchObject({ code: 0, stderr: "" });
    expect(listed.stdout).toMatch(/ {2}\* \S+ +compiled · command line · used [\d -:]+ {2}this one\n/);
    const again = await cli(["devices", "--addr", address], cliEnv);
    expect({ ...again, stdout: withoutTimes(again.stdout) }).toEqual({ ...listed, stdout: withoutTimes(listed.stdout) });
  } catch (error) {
    throw new Error(`${String(error)}\n--- daemon log ---\n${log}`, { cause: error });
  } finally {
    daemon.kill("SIGTERM");
    await daemon.exited;
    await logged;
    await mock.stop();
  }
}, 90_000);
