import { shoreLog } from "../log.ts";

import { runIdleCompaction } from "./idle_compaction.ts";
import { runDeepIdleArchive } from "./deep_archive.ts";
import type { LastRequestCache } from "../cache/last_request.ts";
import type { AutonomyActionResult, AutonomyExecutor } from "./runner.ts";
import type { CompactionReason } from "./tick.ts";
import type { CharacterRegistry } from "../characters.ts";
import { rustJoin } from "../config/dirs.ts";
import type { LoadedConfig } from "../config/loader.ts";
import { usageConfigView } from "../ledger/budget.ts";
import { generateViaStream } from "../llm/generate.ts";
import { thinkingEnabled } from "../llm/request.ts";
import type { GenerateDeps } from "../llm/generate.ts";
import type { GenerateResponse, SidecarRequest } from "../llm/types.ts";
import type { RebuildDeps } from "../cache/rebuild.ts";
import type { AlarmClock } from "./alarm_clock.ts";

export interface InProcessExecutorDeps {
  registry: Pick<CharacterRegistry, "effectiveConfig">;
  cache: LastRequestCache;
  rebuild: RebuildDeps;
  alarms?: AlarmClock;
  notifyCompactionComplete?: (title: string, body: string) => void;
  beginForeground?: () => () => void;
  runActivity?: <T>(run: () => Promise<T>) => Promise<T>;
}

export class InProcessAutonomyExecutor implements AutonomyExecutor {
  readonly #deps: InProcessExecutorDeps;

  constructor(deps: InProcessExecutorDeps) {
    this.#deps = deps;
  }

  async ringAlarms(character: string, now: number): Promise<void> {
    await this.#deps.alarms?.ring(character, now);
  }

  async runCompaction(character: string, _reason: CompactionReason): Promise<AutonomyActionResult> {
    return await this.#withForeground(async () => {
      const config = this.#deps.registry.effectiveConfig(character);
      return await runIdleCompaction(character, {
        config,
        cache: this.#deps.cache,
        rebuild: this.#deps.rebuild,
      });
    });
  }

  async runDeepArchive(character: string): Promise<AutonomyActionResult> {
    return await this.#withForeground(async () => {
      const config = this.#deps.registry.effectiveConfig(character);
      return await runDeepIdleArchive(character, {
        config,
        cache: this.#deps.cache,
        rebuild: this.#deps.rebuild,
        ...(this.#deps.notifyCompactionComplete === undefined
          ? {}
          : { notify: this.#deps.notifyCompactionComplete }),
      });
    });
  }

  async #withForeground<T>(run: () => Promise<T>): Promise<T> {
    const foreground = async () => {
      const end = this.#deps.beginForeground?.();
      try {
        return await run();
      } finally {
        end?.();
      }
    };
    return await (this.#deps.runActivity?.(foreground) ?? foreground());
  }
}

export type CompactionGenerate = (
  request: SidecarRequest,
  model: { provider_key: string; api_key_env?: string | undefined },
  character: string,
) => Promise<GenerateResponse>;

export function compactionGenerate(deps: GenerateDeps, { foreground = false }: { foreground?: boolean } = {}): CompactionGenerate {
  return async (request, model, character) => {
    labelAccountedCall(request, deps.config, character, "label", foreground);
    const { response, fallbacks } = await generateViaStream(
      request,
      { providerKey: model.provider_key, apiKeyEnv: model.api_key_env },
      deps,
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
