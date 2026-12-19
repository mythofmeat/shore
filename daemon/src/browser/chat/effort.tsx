import { useEffect, useRef, useState } from "react";
import type { OperationResult } from "../../operations/types.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { EFFORT_MENU_EVENT, takeEffortMenu } from "../app/intents.ts";
import { configAt } from "../settings_forms.ts";
import { useOperation } from "../settings/shared.tsx";
import { Menu, type MenuItem } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import { toasts } from "../ui/toast.tsx";
import { currentBindings } from "../app/shortcuts.ts";
import { errorText, workspace } from "../app/state.ts";
import { threadProject } from "./models.tsx";

const EFFORT = "reasoning_effort";

let lastDetail: { character: string | null; detail: Extract<OperationResult<"model_settings">, { setting_schema: unknown }> } | undefined;

export function useEffortRequest(available: boolean, settled: boolean, error: string): boolean {
  const [requested, setRequested] = useState(() => takeEffortMenu());
  useEffect(() => {
    const request = (event: Event) => { event.preventDefault(); takeEffortMenu(); setRequested(true); };
    addEventListener(EFFORT_MENU_EVENT, request);
    return () => removeEventListener(EFFORT_MENU_EVENT, request);
  }, []);
  useEffect(() => {
    if (!requested || !(available || settled)) return;
    setRequested(false);
    if (available) return;
    if (error === "") toasts.show("This model does not support reasoning effort.");
    else toasts.show(error, "error");
  }, [requested, available, settled, error]);
  return requested;
}

export interface ModelEffort { known: boolean; levels: readonly string[]; usual: string | undefined; fits: (level: string) => boolean; settled: boolean; error: string }

export function useModelEffort(state: ChromeSnapshot, model: string | undefined): ModelEffort {
  const settings = useOperation(state, "model_settings", { name: model ?? "" }, [], model !== undefined);
  const detail = settings.data !== undefined && "setting_schema" in settings.data && settings.data.model === model ? settings.data : undefined;
  const entry = detail?.setting_schema.find((item) => item.key === EFFORT);
  const levels = entry?.applicability === "honored" ? entry.suggestions : [];
  const effective = detail?.effective_sampler[EFFORT];
  return {
    known: detail !== undefined, levels, usual: typeof effective === "string" ? effective : undefined,
    fits: (level) => levels.includes(level) || (levels.length > 0 && entry?.allow_custom === true),
    settled: model !== undefined && !settings.loading && (detail !== undefined || settings.error !== ""), error: settings.error,
  };
}

export function EffortChip({ state }: { state: ChromeSnapshot }) {
  const thread = state.threads.find((item) => item.id === state.thread);
  const settings = useOperation(state, "model_settings", {}, [state.thread, configAt(state.config, "active_model"), threadProject(state.projects, thread)?.reasoning_effort], state.character !== null);
  const [pending, setPending] = useState<{ value: string | null } | null>(null);
  const latest = useRef(0);
  const fresh = settings.data !== undefined && "setting_schema" in settings.data ? settings.data : undefined;
  if (fresh !== undefined) lastDetail = { character: state.character, detail: fresh };
  const detail = fresh ?? (settings.error === "" && lastDetail?.character === state.character ? lastDetail.detail : undefined);
  const entry = detail?.setting_schema.find((item) => item.key === EFFORT);
  const available = detail !== undefined && entry?.applicability === "honored" && entry.suggestions.length > 0;
  const settled = !settings.loading && (detail !== undefined || settings.error !== "");
  const requested = useEffortRequest(available, settled, settings.error);
  if (!available) return null;
  const own = thread?.reasoning_effort;
  const effective = detail.effective_sampler[EFFORT];
  const saved = typeof effective === "string" ? effective : undefined;
  const current = pending === null ? saved : pending.value ?? undefined;
  const choose = (value: string | null) => {
    const attempt = ++latest.current;
    setPending({ value });
    void (async () => {
      try {
        await workspace.actions.run("thread_effort", { name: state.thread ?? "", effort: value });
        if (attempt === latest.current) await Promise.all([workspace.refreshThreads(), settings.reload()]);
      } catch (error) { toasts.show(errorText(error), "error"); }
      finally { if (attempt === latest.current) setPending(null); }
    })();
  };
  const items: MenuItem[] = [
    ...entry.suggestions.map((level) => ({ label: level, ...(level === current ? { detail: "Current", current: true } : {}), onSelect: () => choose(level) })),
    ...(own === undefined ? [] : ["separator" as const, { label: "Reset to default", onSelect: () => choose(null) }]),
  ];
  return <Menu label="Reasoning effort" items={items} align="start" placement="above" openEvent={EFFORT_MENU_EVENT} keys={currentBindings().effort[0]} defaultOpen={requested} triggerClassName={`effort-chip ${pending === null ? "" : "pending"}`}
    triggerLabel={`Reasoning effort: ${current ?? "default"}${pending === null ? "" : ", saving"}. Change reasoning effort`}
    trigger={<><span className="effort-name">Effort</span>{" "}<span>{current ?? "default"}</span>{pending === null ? <Icon name="chevronUp" size={14} /> : <span className="spinner chip-spinner" aria-hidden="true" />}</>} />;
}
