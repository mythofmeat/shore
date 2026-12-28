import type { LoadedConfig } from "../config/loader.ts";
import { resolvedReasoningReplay, toRequestModel } from "../config/models.ts";
import { readProjects } from "../engine/projects.ts";
import { threadChoice, type ModelledThread } from "../engine/threads.ts";
import { describeError } from "../llm/errors.ts";
import { blockOnEveryKey } from "../llm/generate.ts";
import { buildRequestWithResolvedKey, thinkingEnabled } from "../llm/request.ts";
import { shoreLog } from "../log.ts";
import { Texts } from "../texts/texts.ts";
import { modelFor } from "./setup.ts";

export async function wakePause(config: LoadedConfig, character: string, thread: ModelledThread, env?: NodeJS.ProcessEnv): Promise<string | undefined> {
  try {
    const resolved = modelFor(config, character, threadChoice(thread, readProjects(config.dirs.data, character).projects));
    const { request } = buildRequestWithResolvedKey(toRequestModel(resolved), "", {
      texts: Texts.of(config), messages: [], replay: resolvedReasoningReplay(resolved, config.app.chat.reasoning_replay),
    });
    const context = { character, call_type: "wake", thinking_enabled: thinkingEnabled(request.provider_options) };
    const block = await blockOnEveryKey({ ...request, context }, resolved, { config, env });
    return block?.summary;
  } catch (error) {
    shoreLog.warn(`shore: could not tell whether ${character}'s wakes are paused: ${describeError(error)}`);
    return undefined;
  }
}
