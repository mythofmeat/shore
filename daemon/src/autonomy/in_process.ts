import { shoreLog } from "../log.ts";

import { rustJoin } from "../config/dirs.ts";
import type { LoadedConfig } from "../config/loader.ts";
import { usageConfigView } from "../ledger/budget.ts";
import { ASIDE_CALL_TYPE } from "../llm/aside.ts";
import { generateViaStream } from "../llm/generate.ts";
import type { HandoverDeps } from "../memory/compaction/handover.ts";
import { thinkingEnabled } from "../llm/request.ts";
import type { GenerateDeps } from "../llm/generate.ts";
import type { GenerateResponse, SidecarRequest } from "../llm/types.ts";

export type CompactionGenerate = (
  request: SidecarRequest,
  model: { provider_key: string; api_key_env?: string | undefined },
  character: string,
) => Promise<GenerateResponse>;

export type CharacterGenerateDeps = Omit<GenerateDeps, "config"> & { config: (character: string) => LoadedConfig };

export function compactionGenerate(deps: CharacterGenerateDeps, { foreground = false }: { foreground?: boolean } = {}): CompactionGenerate {
  return async (request, model, character) => {
    const config = deps.config(character);
    labelAccountedCall(request, config, character, "label", foreground);
    const { response, fallbacks } = await generateViaStream(
      request,
      { providerKey: model.provider_key, apiKeyEnv: model.api_key_env },
      { ...deps, config },
      {},
    );
    for (const event of fallbacks) {
      shoreLog.warn(
        `shore: a segment label for ${character} rotated ${event.from.name} → ` +
          `${event.to?.name ?? "(none)"}: ${event.reason}`,
      );
    }
    return response;
  };
}

export function handoverGenerate(deps: CharacterGenerateDeps): HandoverDeps["generate"] {
  return async (request, model, character, options) => {
    const config = deps.config(character);
    labelAccountedCall(request, config, character, ASIDE_CALL_TYPE, true);
    const { response, fallbacks } = await generateViaStream(request, model, { ...deps, config }, options);
    for (const event of fallbacks) {
      shoreLog.warn(`shore: the handover for ${character} rotated ${event.from.name} → ${event.to?.name ?? "(none)"}: ${event.reason}`);
    }
    return response;
  };
}

function labelAccountedCall(
  request: SidecarRequest,
  config: LoadedConfig,
  character: string,
  callType: string,
  foreground = false,
): void {
  const options = request.provider_options;
  request.context = {
    ...request.context,
    ledger: request.context?.ledger ?? rustJoin(config.dirs.data, "shore.db"),
    character,
    call_type: callType,
    foreground,
    thinking_enabled: thinkingEnabled(options),
    ...(options?.cache_ttl === undefined ? {} : { cache_ttl: options.cache_ttl }),
    ...(options?.reasoning_effort === undefined
      ? {}
      : { reasoning_effort: options.reasoning_effort }),
    usage: usageConfigView(config.app),
  };
}
