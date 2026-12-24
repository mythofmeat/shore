import type { ChromeSnapshot } from "../workspace.ts";
import { useOperation } from "../settings/shared.tsx";

export const EFFORT = "reasoning_effort";

export interface ModelEffort { known: boolean; loading: boolean; levels: readonly string[]; usual: string | undefined; fits: (level: string) => boolean }

export function useModelEffort(state: ChromeSnapshot, model: string | undefined, deps: readonly unknown[] = []): ModelEffort {
  const settings = useOperation(state, "model_settings", { name: model ?? "" }, deps, model !== undefined);
  const detail = settings.data !== undefined && "setting_schema" in settings.data && settings.data.model === model ? settings.data : undefined;
  const entry = detail?.setting_schema.find((item) => item.key === EFFORT);
  const levels = entry?.applicability === "honored" ? entry.suggestions : [];
  const effective = detail?.effective_sampler[EFFORT];
  return {
    known: detail !== undefined, loading: settings.loading, levels, usual: levels.length > 0 && typeof effective === "string" ? effective : undefined,
    fits: (level) => levels.includes(level) || (levels.length > 0 && entry?.allow_custom === true),
  };
}
