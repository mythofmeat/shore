import { useEffect, useState } from "react";
import type { ModelInfoResult, ModelPreferenceScope, ModelSettingSchemaEntry, ModelSettingsDetail } from "../../protocol/operations.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { modelSettingControl } from "../model_forms.ts";
import { IconButton, Spinner } from "../ui/controls.tsx";
import { Field, fieldLabel } from "../ui/Field.tsx";
import { toasts } from "../ui/toast.tsx";
import { errorText, workspace } from "../app/state.ts";
import { EFFORT, useModelEffort } from "../chat/effort.tsx";
import { flattenModels, ModelPicker, shortModel, targetLabel, threadProject, useModelListing, withEffort, type ModelTarget } from "../chat/models.tsx";
import { SettingRow, SettingsSection } from "./layout.tsx";
import { NeedsCharacter, useAction, useOperation } from "./shared.tsx";
import { sourceLabel } from "./format.ts";
import { radioKeys } from "../ui/rows.ts";

type Inspect = { kind: "character" } | { kind: "model"; name: string };

function inspectArgs(target: Inspect): { name?: string } {
  return target.kind === "model" ? { name: target.name } : {};
}

function inspectValue(target: Inspect): string {
  return target.kind === "model" ? `model:${target.name}` : "character";
}

const SETTING_LABELS: Readonly<Record<string, string>> = {
  temperature: "Temperature", top_p: "Top P", reasoning_budget_tokens: "Thinking budget", max_output_tokens: "Max output tokens",
  cache_ttl: "Prompt cache TTL", cache_keepalive: "Cache keepalive", cache_keepalive_pings: "Keepalive pings per reply", sdk: "SDK", reasoning_replay: "Replay prior reasoning",
  max_tool_rounds: "Tool rounds", openrouter_routing: "OpenRouter routing", gemini_thinking_mode: "Gemini thinking mode", zai_clear_reasoning: "Z.ai clear reasoning", supports_images: "Images",
};

export function settingLabel(key: string): string {
  return SETTING_LABELS[key] ?? fieldLabel(key);
}

function display(value: unknown): string {
  if (value === null || value === undefined) return "—";
  return typeof value === "string" ? value : JSON.stringify(value);
}

function ModelDetails({ info }: { info: ModelInfoResult }) {
  const rows: [string, unknown][] = [
    ["Provider", info.provider_key], ["Model ID", info.model_id], ["SDK", info.sdk], ["Context window", info.max_context_tokens?.toLocaleString()],
    ["Max output", info.max_output_tokens?.toLocaleString()], ["Temperature", info.temperature], ["Top P", info.top_p], ["Reasoning effort", info.reasoning_effort],
    ["Thinking budget", info.reasoning_budget_tokens], ["Images", info.supports_images === null ? null : info.supports_images ? "Supported" : "Not supported"],
    ["Prompt cache TTL", info.cache_ttl], ["Cache keepalive", info.cache_keepalive], ["Tool rounds", info.max_tool_rounds], ["API key variable", info.api_key_env], ["Base URL", info.base_url],
  ];
  return <dl className="kv">{rows.filter(([, value]) => value !== null && value !== undefined).map(([label, value]) => <div key={label} className="kv-row"><dt>{label}</dt><dd className={label === "Model ID" || label === "Base URL" || label === "API key variable" ? "mono" : ""}>{display(value)}</dd></div>)}</dl>;
}

function SamplerRow({ entry, detail, scope, saved }: { entry: ModelSettingSchemaEntry; detail: ModelSettingsDetail; scope: ModelPreferenceScope; saved: () => void }) {
  const stored = (scope === "global" ? detail.saved_global : detail.saved_character)?.[entry.key];
  const [value, setValue] = useState<unknown>(stored);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setValue(stored); }, [stored]);
  let control;
  try { control = modelSettingControl(entry); } catch { return null; }
  const effective = detail.effective_sampler[entry.key];
  const { run } = useAction();
  const save = async (next: unknown) => {
    setBusy(true);
    try {
      const result = await workspace.actions.run("set_model_setting", { key: entry.key, scope, value: next === undefined ? null : next, name: detail.model });
      if (result.warning !== undefined) toasts.show(result.warning, "error"); else toasts.show(next === undefined ? `${settingLabel(entry.key)} reset` : `${settingLabel(entry.key)} saved`);
      saved();
    } catch (failure) { toasts.show(errorText(failure), "error"); } finally { setBusy(false); }
  };
  const [scopes, setScopes] = useState<string>();
  const where = () => void run(async () => {
    const result = await workspace.actions.run("model_settings", { key: entry.key, name: detail.model });
    if (!("setting_schema" in result)) return undefined;
    const global = result.saved_global?.[entry.key];
    const own = result.saved_character?.[entry.key];
    setScopes([own === undefined ? "Not set for character" : `Character override: ${display(own)}`, global === undefined ? "not set globally" : `global override: ${display(global)}`, `effective: ${display(result.effective_sampler[entry.key])}`, result.scopes[entry.key] === null || result.scopes[entry.key] === undefined ? "" : `source: ${String(result.scopes[entry.key])}`].filter(Boolean).join("; "));
    return undefined;
  });
  const note = entry.applicability === "ignored" ? "Ignored by this provider. Reset to clear." : `Current value: ${display(effective)}`;
  return <SettingRow label={settingLabel(entry.key)} description={scopes ?? note}>
    <Field control={control} value={value} change={setValue} label={settingLabel(entry.key)} id={`sampler-${entry.key}`} />
    <button type="button" className="button" disabled={busy || JSON.stringify(value) === JSON.stringify(stored)} onClick={() => void save(value)}>Save</button>
    {stored === undefined ? null : <button type="button" className="button ghost" disabled={busy} onClick={() => void save(undefined)}>Reset</button>}
    <IconButton icon="info" label={`Where is ${settingLabel(entry.key)} set?`} onClick={where} />
  </SettingRow>;
}

function savedFor(detail: ModelSettingsDetail, scope: ModelPreferenceScope, key: string): boolean {
  return (scope === "global" ? detail.saved_global : detail.saved_character)?.[key] !== undefined;
}

function ModelSettings({ state }: { state: ChromeSnapshot }) {
  const [scope, setScope] = useState<ModelPreferenceScope>("character");
  const [version, setVersion] = useState({});
  const { data, error } = useOperation(state, "model_settings", {}, [version]);
  const detail = data !== undefined && "setting_schema" in data ? data : undefined;
  return <SettingsSection title={detail === undefined ? "Model settings" : `Settings for ${shortModel(detail.model)}`} description="Settings supported by this model’s provider. Empty fields inherit the configured default."
    actions={<div className="segmented" role="radiogroup" aria-label="Save settings for" onKeyDown={radioKeys}>
      <button type="button" role="radio" aria-checked={scope === "character"} onClick={() => setScope("character")}>{state.character}</button>
      <button type="button" role="radio" aria-checked={scope === "global"} onClick={() => setScope("global")}>All characters</button>
    </div>}>
    {error === "" ? null : <p className="form-error" role="alert">{error}</p>}
    {detail === undefined ? error === "" ? <Spinner label="Loading model settings" /> : null : <div className="rows">
      {detail.setting_schema.filter((entry) => entry.key !== EFFORT && entry.applicability !== "rejected" && (entry.applicability !== "ignored" || savedFor(detail, scope, entry.key))).map((entry) => <SamplerRow key={`${entry.key}:${scope}`} entry={entry} detail={detail} scope={scope} saved={() => { setVersion({}); }} />)}
    </div>}
  </SettingsSection>;
}

export function ModelsPage({ state }: { state: ChromeSnapshot }) {
  const { listing, reload } = useModelListing(state);
  const changed = async () => { workspace.noteActiveModel((await reload()).active ?? null); };
  const [picker, setPicker] = useState<ModelTarget | null>(null);
  const [inspect, setInspect] = useState<Inspect>({ kind: "character" });
  const info = useOperation(state, "model_info", inspectArgs(inspect), [listing]);
  const standard = useModelEffort(state, listing?.character_default, [listing]);
  if (state.character === null) return <NeedsCharacter state={state} />;
  const thread = state.threads.find((item) => item.id === state.thread);
  const project = threadProject(state.projects, thread);
  const row = (target: ModelTarget, model: string | undefined, effort: string | undefined, source: string) => <SettingRow key={target.kind} label={targetLabel(target, state.character)} description={sourceLabel(source, state.character)}>
    <button type="button" className="select-button" onClick={() => setPicker(target)}><span className="mono">{model === undefined ? effort ?? "Not set" : withEffort(model, effort)}</span></button>
  </SettingRow>;
  return <>
    <p className="settings-description">Model selection for {state.character}. Changes apply on the next response.</p>
    <SettingsSection title="Chat">
      <div className="rows">
        {row({ kind: "character" }, listing?.character_default, standard.usual, "character")}
        {project === undefined || project.archived !== undefined ? null : row({ kind: "project", id: project.id, name: project.name }, project.chat_model, project.reasoning_effort, project.chat_model === undefined ? "thread-default" : `project ${project.name}`)}
        {state.thread === null ? null : row({ kind: "thread" }, thread?.chat_model, thread?.reasoning_effort, thread?.chat_model === undefined ? project?.chat_model === undefined ? "thread-default" : `inherits project ${project.name}` : `thread ${state.thread}`)}
      </div>
    </SettingsSection>
    <SettingsSection title="Model details" actions={<select className="select" aria-label="Show details for" value={inspectValue(inspect)} onChange={(event) => {
      const value = event.target.value;
      setInspect(value === "character" ? { kind: "character" } : { kind: "model", name: value.slice(6) });
    }}>
      <option value="character">Chat</option>
      <optgroup label="Any model">{flattenModels(listing).map((model) => <option key={model.qualified_name} value={`model:${model.qualified_name}`}>{model.qualified_name}</option>)}</optgroup>
    </select>}>
      {info.error === "" ? null : <p className="form-error" role="alert">{info.error}</p>}
      {info.data === undefined ? info.error === "" ? <Spinner label="Loading model details" /> : null : <div className="rows padded"><p className="setting-label mono">{info.data.qualified_name}</p><ModelDetails info={info.data} /></div>}
    </SettingsSection>
    {inspect.kind === "model" ? null : <ModelSettings state={state} />}
    {picker === null ? null : <ModelPicker state={state} target={picker} scopes={false} close={() => setPicker(null)} changed={changed} />}
  </>;
}
