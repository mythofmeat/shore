import { applyBackgroundSettings, configView, resolveChatModelForCharacter, threadSampler, type ThreadChoice } from "../config/preferences.ts";
import { rustJoin } from "../config/dirs.ts";
import { findEffectiveModel } from "../config/effective_catalog.ts";
import type { LoadedConfig } from "../config/loader.ts";
import { resolvedReasoningReplay, toRequestModel } from "../config/models.ts";
import { credentialEntry } from "../handler/tool_context.ts";
import { usageConfigView, type CallBlock } from "../ledger/budget.ts";
import { budgetBlockFor } from "../ledger/gate.ts";
import { buildRequestWithProviderKeys, thinkingEnabled } from "../llm/request.ts";
import { Texts } from "../texts/texts.ts";
import { backgroundTaskModel } from "./background_model.ts";

// The usage budget that would stop a wake in this thread before its first call. A schedule asks before it runs its check,
// so a check doesn't run for a wake that couldn't start. It is the question a wake asks itself, put to an empty request
// on the model the wake would use.
export function wakeBudgetBlock(config: LoadedConfig, character: string, thread: string, choice: ThreadChoice, env: NodeJS.ProcessEnv | undefined, now: number): CallBlock | undefined {
  try {
    const chat = resolveChatModelForCharacter(configView(config), character, (view, cacheDir, name, includeHidden) => findEffectiveModel(view, cacheDir, name, includeHidden), choice);
    if (chat === undefined) return undefined;
    const model = backgroundTaskModel(config, character) ?? applyBackgroundSettings(config.dirs.data, character, "wake", chat, threadSampler(choice, chat));
    const entry = config.providers.get(model.providerKey);
    const built = buildRequestWithProviderKeys(
      toRequestModel(model),
      entry === undefined ? undefined : credentialEntry(entry),
      { texts: Texts.of(config), messages: [], replay: resolvedReasoningReplay(model, config.app.chat.reasoning_replay) },
      env,
    );
    const probe = built.request;
    probe.context = {
      ...probe.context,
      ledger: rustJoin(config.dirs.data, "shore.db"),
      usage: usageConfigView(config.app),
      character,
      thread,
      call_type: "wake",
      thinking_enabled: thinkingEnabled(probe.provider_options),
      ...(built.api_key_name === undefined ? {} : { api_key_name: built.api_key_name }),
    };
    return budgetBlockFor(probe, now);
  } catch {
    // Without a model or a key the wake can't start either, and it says so itself when it tries.
    return undefined;
  }
}
