import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { TurnAutonomyBridge } from "../src/autonomy/registration.ts";
import { loadConfig } from "../src/config/loader.ts";
import { Diagnostics } from "../src/diagnostics.ts";
import { dispatchCommand } from "../src/handler/commands.ts";
import { buildCommandPathDeps } from "../src/handler/deps.ts";
import { configureAgyAccount } from "../src/llm/agy_account.ts";
import type { AgyPlanLimitsReport } from "../src/protocol/operations.ts";
import { createRuntime } from "../src/runtime.ts";
import { DEFAULT_HANDSHAKE } from "../src/swp/handshake.ts";
import { SessionRouter } from "../src/swp/session.ts";
import { testTmp } from "./support/tmp.ts";

afterEach(() => {
  configureAgyAccount();
});

const LIMITS = [
  { group: "Gemini Models", label: "Weekly Limit Remaining", percentLeft: 40, resetsAt: "2099-01-01T00:00:00Z" },
  { group: "Claude and GPT models", label: "Weekly Limit Remaining", percentLeft: 90, resetsAt: "2099-01-01T00:00:00Z" },
];

async function reported(providers: readonly string[], model: string, args: Record<string, unknown>): Promise<unknown> {
  const home = await mkdtemp(testTmp("shore-agy-usage-"));
  await mkdir(join(home, "config", "characters", "ada", "workspace"), { recursive: true });
  await writeFile(join(home, "config", "characters", "ada", "workspace", "SOUL.md"), "Ada");
  await writeFile(join(home, "config", "config.toml"), [
    ...providers.flatMap((provider) => provider === "openai" ? ["[providers.openai]", 'api_key_env = "SHORE_TEST_AGY_USAGE_KEY"'] : [`[providers.${provider}]`]),
    "[chat]", `model = "${model}"`, `[chat."${model}"]`, "max_output_tokens = 100", "",
  ].join("\n"));
  const config = loadConfig(join(home, "config", "config.toml"), {
    env: { SHORE_CONFIG_DIR: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_CACHE_HOME: join(home, "cache"), XDG_RUNTIME_DIR: join(home, "run") },
    onWarn: () => {},
  });
  const runtime = await createRuntime({ config, providers: {}, env: {} });
  const commands = buildCommandPathDeps({
    runtime, autonomy: new TurnAutonomyBridge(runtime.autonomy), diagnostics: new Diagnostics(),
    router: new SessionRouter(), handshake: DEFAULT_HANDSHAKE, providers: runtime.providers, env: {},
  });
  configureAgyAccount(() => Promise.resolve({ signedIn: true, detail: "", limits: LIMITS }));
  try {
    const reply = await dispatchCommand(commands, { name: "usage", args }, {
      session: { sessionId: 1, clientId: 1, clientType: "test", clientName: "test", capabilities: [], selectedCharacter: "ada", selectedThread: null },
      rid: "usage",
      kind: "command",
    });
    if (reply.type !== "command_output") throw new Error(`usage answered ${reply.type}`);
    const report = reply.data as { mode: string; agy_plan_limits?: AgyPlanLimitsReport | null };
    return [report.mode, report.agy_plan_limits === undefined || report.agy_plan_limits === null ? report.agy_plan_limits : report.agy_plan_limits.groups.map((group) => group.name)];
  } finally {
    await runtime.autonomy.shutdown();
    await runtime.shutdown();
  }
}

test("a summary carries agy's limits whenever a provider runs on agy, and a budget report only when the conversation's model does, with that model's own", async () => {
  expect([
    await reported(["agy", "openai"], "agy:gemini-4-carbon", { budget: true }),
    await reported(["agy", "openai"], "openai:gpt-x", { budget: true }),
    await reported(["agy", "openai"], "openai:gpt-x", {}),
    await reported(["openai"], "openai:gpt-x", {}),
  ]).toEqual([
    ["budget", ["Gemini Models"]],
    ["budget", undefined],
    ["summary", ["Gemini Models", "Claude and GPT models"]],
    ["summary", null],
  ]);
}, 60_000);
