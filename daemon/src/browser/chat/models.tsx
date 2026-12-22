import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import type { ModelListing, ModelSummary, ProjectView, ThreadView } from "../../protocol/operations.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { Dialog, IconButton, Spinner } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import { pickStep, radioKeys } from "../ui/rows.ts";
import { toasts } from "../ui/toast.tsx";
import { CONVERSATION_DIALOG_EVENT } from "../app/intents.ts";
import { currentBindings } from "../app/shortcuts.ts";
import { errorText, workspace } from "../app/state.ts";
import { configAt } from "../settings_forms.ts";
import { withKeys } from "../ui/keys.tsx";
import { counted } from "../ui/words.ts";
import { useOperation } from "../settings/shared.tsx";
import { readsThinkingOf, type ThinkingModel } from "../../llm/thinking_readers.ts";
import { EFFORT, useModelEffort, type ModelEffort } from "./effort.tsx";

export type ModelTarget = { kind: "thread"; id?: string } | { kind: "project"; id: string; name: string } | { kind: "character" };

export interface ModelChoice { model: string | null; effort: string | null }

export function threadProject(projects: readonly ProjectView[], thread: Pick<ThreadView, "project"> | undefined): ProjectView | undefined {
  return thread?.project === undefined ? undefined : projects.find((each) => each.id === thread.project);
}

export function useModelListing(state: ChromeSnapshot, includeHidden = false, favoritesOnly = false, deps: readonly unknown[] = []): { listing: ModelListing | undefined; reload: () => Promise<ModelListing>; error: string } {
  const [listing, setListing] = useState<ModelListing>();
  const [error, setError] = useState("");
  const request = useCallback(async () => await workspace.actions.run("list_models", { include_hidden: includeHidden, ...(favoritesOnly ? { favorites_only: true } : {}) }), [includeHidden, favoritesOnly]);
  useEffect(() => {
    if (state.status !== "ready" || state.character === null) return;
    let alive = true;
    request()
      .then((result) => { if (alive) { setListing(result); setError(""); } })
      .catch((failure: unknown) => { if (alive) setError(errorText(failure)); });
    return () => { alive = false; };
  }, [state.status, state.character, state.thread, request, ...deps]);
  const reload = useCallback(async () => { const result = await request(); setListing(result); setError(""); return result; }, [request]);
  return { listing, reload, error };
}

interface PendingModel extends ModelChoice { character: string | null; thread: string | null; attempt: number }

class PendingModelStore {
  #pending: PendingModel | null = null;
  readonly #listeners = new Set<() => void>();
  subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  getSnapshot = (): PendingModel | null => this.#pending;
  set(value: PendingModel | null): void {
    this.#pending = value;
    for (const listener of this.#listeners) listener();
  }
}

export const pendingModels = new PendingModelStore();
let pendingAttempts = 0;

export function usePendingModel(state: Pick<ChromeSnapshot, "character" | "thread">): ModelChoice | undefined {
  const pending = useSyncExternalStore(pendingModels.subscribe, pendingModels.getSnapshot);
  return pending !== null && pending.character === state.character && pending.thread === state.thread ? { model: pending.model, effort: pending.effort } : undefined;
}

let lastShown: { character: string | null; listing?: ModelListing | undefined; effort?: string | undefined } | undefined;

export function useModelPicking(): [boolean, (picking: boolean) => void] {
  const [picking, setPicking] = useState(false);
  useEffect(() => {
    const open = (event: Event) => { if ((event as CustomEvent<string>).detail === "model") setPicking(true); };
    addEventListener(CONVERSATION_DIALOG_EVENT, open);
    return () => removeEventListener(CONVERSATION_DIALOG_EVENT, open);
  }, []);
  return [picking, setPicking];
}

export function ModelChipButton({ model, effort, saving = false, disabled, open }: { model: string | null | undefined; effort: string | null | undefined; saving?: boolean; disabled: boolean; open: () => void }) {
  const level = effort ?? undefined;
  return <button type="button" className={`model-chip ${saving ? "pending" : ""}`} aria-label={`Chat model: ${model ?? "unknown"}${level === undefined ? "" : `, ${level}`}${saving ? ", saving" : ""}. Choose a model`} title={withKeys("Choose a model", currentBindings().model[0])} disabled={disabled} onClick={open}>
    <span className="mono">{model === undefined ? "…" : shortModel(model)}</span>{level === undefined ? null : <span className="chip-effort">{level}</span>}{saving ? <span className="spinner chip-spinner" aria-hidden="true" /> : <Icon name="chevronUp" size={14} />}
  </button>;
}

export function ModelChip({ state }: { state: ChromeSnapshot }) {
  const thread = state.threads.find((item) => item.id === state.thread);
  const project = threadProject(state.projects, thread);
  const choices = [thread?.chat_model, thread?.reasoning_effort, project?.chat_model, project?.reasoning_effort];
  const { listing, reload } = useModelListing(state, false, false, choices);
  const settings = useOperation(state, "model_settings", {}, [state.thread, configAt(state.config, "active_model"), ...choices], state.character !== null);
  const [picking, setPicking] = useModelPicking();
  const pending = usePendingModel(state);
  const kept = lastShown?.character === state.character ? lastShown : undefined;
  const detail = settings.data !== undefined && "setting_schema" in settings.data ? settings.data : undefined;
  const honored = detail?.setting_schema.some((item) => item.key === EFFORT && item.applicability === "honored" && item.suggestions.length > 0) === true;
  const effective = detail?.effective_sampler[EFFORT];
  const known = listing ?? kept?.listing;
  const effort = detail === undefined ? settings.error === "" ? kept?.effort : undefined : honored && typeof effective === "string" ? effective : undefined;
  lastShown = { character: state.character, listing: known, effort };
  const active = known === undefined ? undefined : known.active ?? null;
  const changed = async () => {
    const [models] = await Promise.all([reload(), settings.reload()]);
    workspace.noteActiveModel(models.active ?? null);
  };
  return <>
    <ModelChipButton model={pending?.model ?? active} effort={pending === undefined ? effort : pending.effort} saving={pending !== undefined} disabled={state.status !== "ready"} open={() => setPicking(true)} />
    {picking ? <ModelPicker state={state} close={() => setPicking(false)} changed={changed} /> : null}
  </>;
}

export function shortModel(name: string | null | undefined): string {
  if (name === null || name === undefined || name === "") return "No model";
  const index = name.indexOf(":");
  return index < 0 ? name : name.slice(index + 1);
}

export function withEffort(model: string, effort: string | null | undefined): string {
  return effort === null || effort === undefined ? model : `${model} · ${effort}`;
}

export function flattenModels(listing: ModelListing | undefined): ModelSummary[] {
  if (listing === undefined) return [];
  return Object.values(listing.models).flat().sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.qualified_name.localeCompare(b.qualified_name));
}

function thinkingModel(name: string | null | undefined): ThinkingModel | undefined {
  const index = name?.indexOf(":") ?? -1;
  return name === null || name === undefined || index < 0 ? undefined : { provider: name.slice(0, index), model: name.slice(index + 1) };
}

export function losesThinking(thread: Pick<ThreadView, "thinking">, from: string | null | undefined, to: string | null | undefined): boolean {
  const [current, next] = [thinkingModel(from), thinkingModel(to)];
  return next !== undefined && (thread.thinking ?? []).some((writer) => !readsThinkingOf(next, writer) && (current === undefined || readsThinkingOf(current, writer)));
}

export function threadsUsing(state: Pick<ChromeSnapshot, "threads" | "projects">, target: Exclude<ModelTarget, { kind: "thread" }>): ThreadView[] {
  return state.threads.filter((thread) => thread.archived === undefined && thread.chat_model === undefined &&
    (target.kind === "project" ? thread.project === target.id : threadProject(state.projects, thread)?.chat_model === undefined));
}

export function targetLabel(target: ModelTarget, character: string | null): string {
  switch (target.kind) {
    case "thread": return target.id === undefined ? "This thread" : `Thread ${target.id}`;
    case "project": return `Project ${target.name}`;
    case "character": return `${character ?? "Character"}’s default`;
  }
}

async function applyModel(state: ChromeSnapshot, target: ModelTarget, { model, effort }: ModelChoice, usual: string | undefined, includeHidden: boolean): Promise<void> {
  switch (target.kind) {
    case "thread": await workspace.actions.run("thread_model", { name: target.id ?? state.thread ?? "", model, effort }); break;
    case "project": workspace.noteProjects((await workspace.actions.run("edit_project", { id: target.id, model, effort })).projects); break;
    case "character":
      if (model === null) await workspace.actions.run("reset_model", {});
      else await workspace.actions.run("switch_model", { name: model, include_hidden: includeHidden, ...(effort === null || effort === usual ? {} : { effort }) });
      break;
  }
}

function EffortField({ offered, current, choose, submit }: { offered: ModelEffort; current: string | undefined; choose: (level: string) => void; submit: () => void }) {
  const levels = current === undefined || offered.levels.includes(current) ? offered.levels : [...offered.levels, current];
  return <div className="picker-effort">
    <span>Reasoning effort</span>
    {offered.levels.length === 0 ? offered.known ? <span className="muted">This model does not support reasoning effort.</span> : null
      : <div className="segmented" role="radiogroup" aria-label="Reasoning effort" onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); submit(); } else radioKeys(event); }}>
        {levels.map((level) => <button key={level} type="button" role="radio" aria-checked={level === current} onClick={() => choose(level)}>{level}</button>)}
      </div>}
  </div>;
}

export function ModelPicker({ state, close, target: initial, changed, scopes = true, current, pick, title, within }: {
  state: ChromeSnapshot; close: () => void; target?: ModelTarget; changed?: () => void | Promise<void>; scopes?: boolean; current?: ModelChoice; pick?: (choice: ModelChoice) => void; title?: string; within?: ProjectView | null;
}) {
  const [hidden, setHidden] = useState(false);
  const [favorites, setFavorites] = useState(false);
  const { listing, error } = useModelListing(state, hidden, favorites);
  const [query, setQuery] = useState("");
  const thread = state.threads.find((item) => item.id === state.thread);
  const project = threadProject(state.projects, thread);
  const projectScope: Extract<ModelTarget, { kind: "project" }> | undefined = project === undefined || project.archived !== undefined ? undefined : { kind: "project", id: project.id, name: project.name };
  const [target, setTarget] = useState<ModelTarget>(initial ?? { kind: "thread" });
  const [picked, setPicked] = useState<string | null>();
  const [level, setLevel] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState(false);

  const subject = target.kind === "thread" && target.id !== undefined ? state.threads.find((item) => item.id === target.id) : thread;
  const above = target.kind !== "thread" ? undefined : within === undefined ? threadProject(state.projects, subject) : within ?? undefined;
  const holder = target.kind === "project" ? state.projects.find((each) => each.id === target.id) : target.kind === "thread" ? subject : undefined;
  const saved: ModelChoice = current ?? { model: (target.kind === "character" ? listing?.character_default : holder?.chat_model) ?? null, effort: holder?.reasoning_effort ?? null };
  const inherited = target.kind === "character" ? undefined : above?.chat_model ?? listing?.character_default;
  const usualOf = (offered: ModelEffort) => above?.reasoning_effort !== undefined && offered.fits(above.reasoning_effort) ? above.reasoning_effort : offered.usual;
  const before = useModelEffort(state, saved.model ?? inherited);
  const started = saved.effort !== null && before.fits(saved.effort) ? saved.effort : usualOf(before);

  const needle = query.trim().toLowerCase();
  const models = useMemo(() => flattenModels(listing).filter((model) => model.qualified_name.toLowerCase().includes(needle) || model.name.toLowerCase().includes(needle)), [listing, needle]);
  const unlisted = needle === "" && listing !== undefined && saved.model !== null && !models.some((model) => model.qualified_name === saved.model) ? saved.model : undefined;
  const names: (string | null)[] = [...(needle === "" ? [null] : []), ...(unlisted === undefined ? [] : [unlisted]), ...models.map((model) => model.qualified_name)];
  const chosen = picked !== undefined && names.includes(picked) ? picked : needle === "" ? undefined : names[0];
  const kept = chosen === undefined || (chosen !== null && chosen === saved.model);
  const selected = kept ? saved.model : chosen;
  const runs = selected ?? inherited;
  const offered = useModelEffort(state, runs);
  const own = level !== undefined && offered.fits(level) ? level : undefined;
  const carried = selected !== null && started !== undefined && offered.fits(started) ? started : undefined;
  const effort = own ?? (kept ? started : usualOf(offered) ?? carried);
  const choice: ModelChoice = { model: selected, effort: own ?? (kept ? saved.effort : chosen === null ? null : effort ?? null) };
  const same = choice.model === saved.model && (choice.effort === saved.effort || (target.kind === "character" && choice.effort === started));
  const nothing = same || (needle !== "" && models.length === 0);

  useEffect(() => { void workspace.refreshThreads(); }, []);
  const inUse = (target.kind === "character" ? listing?.character_default : holder?.chat_model) ?? inherited;
  const affected = target.kind !== "thread" ? threadsUsing(state, target) : within === undefined && subject !== undefined ? [subject] : [];
  const losing = affected.filter((each) => losesThinking(each, inUse, runs));
  const only = losing.length === 1 && (target.kind === "thread" || losing[0]?.id === state.thread);

  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { list.current?.querySelector("[role=option][aria-selected=true]")?.scrollIntoView({ block: "nearest" }); }, [selected, listing]);
  const usesIt = thread?.chat_model === undefined && project?.chat_model === undefined;
  const forChat = (target.kind === "thread" && (target.id ?? state.thread) === state.thread) || (target.kind === "project" && thread?.chat_model === undefined) || (target.kind === "character" && usesIt);
  const apply = async () => {
    await applyModel(state, target, choice, offered.usual, hidden);
    if (forChat) await workspace.refreshThreads();
    await changed?.();
    toasts.show(`${targetLabel(target, state.character)} now uses ${withEffort(choice.model === null ? "the default model" : shortModel(choice.model), choice.effort)}`);
  };
  const save = async () => {
    if (pick !== undefined) { pick(choice); close(); return; }
    if (!forChat) {
      setBusy(true);
      try { await apply(); close(); }
      catch (failure) { toasts.show(errorText(failure), "error"); } finally { setBusy(false); }
      return;
    }
    const attempt = ++pendingAttempts;
    pendingModels.set({ character: state.character, thread: state.thread, model: runs ?? null, effort: effort ?? null, attempt });
    close();
    try { await apply(); }
    catch (failure) { toasts.show(errorText(failure), "error"); }
    finally { if (pendingModels.getSnapshot()?.attempt === attempt) pendingModels.set(null); }
  };
  const submit = () => { if (!nothing && !busy) setAsked(true); };
  const waiting = (selected !== null || level !== undefined) && (before.loading || offered.loading);
  useEffect(() => {
    if (!asked || waiting) return;
    setAsked(false);
    void save();
  }, [asked, waiting]);

  const keys = (event: KeyboardEvent<HTMLElement>) => {
    if (busy || (event.target instanceof HTMLElement && event.target.closest("input[type=search], [role=option]") === null)) return;
    if (event.key === "Enter") { event.preventDefault(); submit(); return; }
    const next = pickStep(event.key, names.indexOf(selected), names.length);
    if (next === undefined || names.length === 0) return;
    event.preventDefault();
    setPicked(names[next]);
  };
  const [stars, setStars] = useState<ReadonlyMap<string, boolean>>(new Map());
  const starred = (model: ModelSummary) => stars.get(model.qualified_name) ?? model.favorite;
  const favorite = async (model: ModelSummary) => {
    const next = !starred(model);
    setStars(new Map(stars).set(model.qualified_name, next));
    try { await workspace.actions.run("favorite_model", { name: model.qualified_name, favorite: next }); }
    catch (failure) {
      setStars((known) => { const reverted = new Map(known); reverted.delete(model.qualified_name); return reverted; });
      toasts.show(errorText(failure), "error");
    }
  };
  const resetLabel = target.kind === "character" ? "Use default model"
    : above?.chat_model !== undefined ? `Use ${above.name}’s model` : `Use ${state.character ?? "the character"}’s default`;
  const inheriting = selected === null && (chosen === null || target.kind !== "character");
  const stop = Math.max(0, models.findIndex((model) => model.qualified_name === selected));
  const check = <Icon name="check" size={16} className="picker-check" />;
  return <Dialog title={title ?? (scopes ? "Choose a model" : target.kind === "project" ? `Model for project ${target.name}` : `Model for ${targetLabel(target, state.character).toLowerCase()}`)} close={close} wide footer={<>
    <button type="button" className="button" onClick={close}>Cancel</button>
    <button type="button" className="button primary" disabled={nothing || busy || asked} onClick={submit}>{pick === undefined ? "Save" : "Choose"}</button>
  </>}>
    {scopes ? <div className="segmented" role="radiogroup" aria-label="Apply to" onKeyDown={radioKeys}>
      <button type="button" role="radio" aria-checked={target.kind === "thread"} onClick={() => setTarget({ kind: "thread" })}>This thread</button>
      {projectScope === undefined ? null : <button type="button" role="radio" aria-checked={target.kind === "project"} onClick={() => setTarget(projectScope)}>This project</button>}
      <button type="button" role="radio" aria-checked={target.kind === "character"} onClick={() => setTarget({ kind: "character" })}>{state.character ?? "Character"}’s default</button>
    </div> : null}
    <div className="picker-tools">
      <label className="sidebar-search picker-search"><Icon name="search" size={16} /><input type="search" data-autofocus aria-label="Search models" placeholder="Search models" value={query} onChange={(event) => { setQuery(event.target.value); setPicked(undefined); }} onKeyDown={keys} /></label>
      <label className="check"><input type="checkbox" checked={favorites} onChange={(event) => setFavorites(event.target.checked)} />Favorites</label>
      <label className="check"><input type="checkbox" checked={hidden} onChange={(event) => setHidden(event.target.checked)} />Show hidden</label>
    </div>
    {error === "" ? null : <p className="form-error" role="alert">{error}</p>}
    <div className="picker-list" role="listbox" aria-label="Models" ref={list} onKeyDown={keys}>
      {needle === "" ? <div className={`picker-row ${inheriting ? "on" : ""}`}>
        <button type="button" role="option" aria-selected={inheriting} tabIndex={-1} className="picker-item" disabled={busy} onClick={() => setPicked(null)}>
          <span className="picker-name">{resetLabel}</span>
          {inherited === undefined ? null : <span className="picker-detail mono">{shortModel(inherited)}</span>}
          {inheriting ? check : null}
        </button>
      </div> : null}
      {unlisted === undefined ? null : <div className={`picker-row ${unlisted === selected ? "on" : ""}`}>
        <button type="button" role="option" aria-selected={unlisted === selected} tabIndex={-1} className="picker-item" disabled={busy} onClick={() => setPicked(unlisted)}>
          <span className="picker-name mono">{unlisted}</span>
          {unlisted === selected ? check : null}
        </button>
      </div>}
      {listing === undefined ? <div className="picker-empty"><Spinner label="Loading models" /></div> : models.length === 0 ? <p className="picker-empty">{favorites ? "No favorite models yet. Star a model to add it." : "No models match."}</p> : models.map((model, index) =>
        <div key={model.qualified_name} className={`picker-row ${model.qualified_name === selected ? "on" : ""}`}>
          <button type="button" role="option" aria-selected={model.qualified_name === selected} tabIndex={-1} className="picker-item" disabled={busy} onClick={() => setPicked(model.qualified_name)}>
            <span className="picker-name mono">{model.qualified_name}</span>
            {model.name !== model.model_id ? <span className="picker-detail">{model.name}</span> : null}
            {model.hidden ? <span className="tag muted-tag">hidden</span> : null}
            {model.qualified_name === selected ? check : null}
          </button>
          <IconButton icon="star" tabIndex={index === stop ? 0 : -1} label={starred(model) ? `Remove ${model.qualified_name} from favorites` : `Add ${model.qualified_name} to favorites`} className={starred(model) ? "favorite" : ""} onClick={() => void favorite(model)} />
        </div>)}
    </div>
    {losing.length === 0 ? null : <p className="picker-warning" role="status">This model can’t read earlier thinking in {only ? "this thread" : counted(losing.length, "thread")}.</p>}
    <EffortField offered={offered} current={effort} choose={setLevel} submit={submit} />
  </Dialog>;
}
