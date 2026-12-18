import { query, type ModelInfo, type Query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { tmpdir } from "node:os";
import { canonicalModelId } from "../../config/models.ts";
import { claudeAccountInUse } from "../../ledger/plan_limits.ts";
import { toRfc3339 } from "../../ledger/zoned.ts";
import type { DiscoveredModel, DiscoveryResult } from "../discovery.ts";
import { claudeAgentEnvironment } from "./claude_agent.ts";
import { claudeCodeLaunchFailure, claudeCodeOptions } from "./claude_code.ts";

export type ClaudeAgentModelQuery = (params: Parameters<typeof query>[0]) => Pick<Query, "supportedModels" | "close">;

function realModelId(model: ModelInfo): string {
  const resolved = model.resolvedModel ?? "";
  if (resolved === "") return canonicalModelId(model.value);
  const tag = /\[\d+m\]$/.exec(model.value)?.[0] ?? "";
  return canonicalModelId(resolved.endsWith(tag) ? resolved : resolved + tag);
}

function defaultLast(a: ModelInfo, b: ModelInfo): number {
  return Number(a.value === "default") - Number(b.value === "default");
}

function discovered(providerKey: string, baseUrl: string | undefined, modelId: string, model: ModelInfo, discoveredAt: string): DiscoveredModel {
  return {
    provider_key: providerKey,
    model_id: modelId,
    display_name: model.displayName,
    description: model.description,
    sdk: "claude_agent",
    ...(baseUrl === undefined ? {} : { base_url: baseUrl }),
    support: {
      ...(model.supportsEffort === undefined && model.supportedEffortLevels === undefined ? {} : {
        effort: { supported: model.supportsEffort !== false, levels: model.supportedEffortLevels ?? [] },
      }),
      ...(model.supportsAdaptiveThinking === undefined ? {} : {
        thinking: { adaptive: model.supportsAdaptiveThinking },
      }),
    },
    raw_provider_metadata: model,
    discovered_at: discoveredAt,
  };
}

export async function discoverClaudeAgent(
  providerKey: string,
  baseUrl?: string,
  runQuery: ClaudeAgentModelQuery = query,
): Promise<DiscoveryResult<DiscoveredModel[]>> {
  const abortController = new AbortController();
  const timeout = setTimeout(() => abortController.abort(), 30_000);
  timeout.unref();
  let session: ReturnType<ClaudeAgentModelQuery> | undefined;
  try {
    session = runQuery({
      prompt: (async function* (): AsyncGenerator<SDKUserMessage> {})(),
      options: {
        cwd: tmpdir(), env: claudeAgentEnvironment(baseUrl, "", claudeAccountInUse().configDir), ...(await claudeCodeOptions()), abortController,
        settingSources: [], strictMcpConfig: true, tools: [], skills: [],
        persistSession: false,
      },
    });
    const models = await session.supportedModels();
    const discoveredAt = toRfc3339(Date.now());
    const found = new Map<string, DiscoveredModel>();
    for (const model of [...models].sort(defaultLast)) {
      const modelId = realModelId(model);
      if (!found.has(modelId)) found.set(modelId, discovered(providerKey, baseUrl, modelId, model, discoveredAt));
    }
    return { ok: [...found.values()] };
  } catch (e) {
    const failure = claudeCodeLaunchFailure(e) ?? e;
    return { err: { kind: "network", provider: providerKey, message: failure instanceof Error ? failure.message : String(failure) } };
  } finally {
    clearTimeout(timeout);
    session?.close();
  }
}
