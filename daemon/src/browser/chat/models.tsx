import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ModelListing, ModelSummary, ProjectView, ThreadView } from "../../protocol/operations.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { Dialog, IconButton, Spinner } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import { pickStep, radioKeys } from "../ui/rows.ts";
import { toasts } from "../ui/toast.tsx";
import { CONVERSATION_DIALOG_EVENT, takeConversationDialog } from "../app/intents.ts";
import { currentBindings } from "../app/shortcuts.ts";
import { errorText, workspace } from "../app/state.ts";
import { withKeys } from "../ui/keys.tsx";

export type ModelTarget = { kind: "thread"; id?: string } | { kind: "project"; id: string; name: string } | { kind: "character" };

export function threadProject(projects: readonly ProjectView[], thread: Pick<ThreadView, "project"> | undefined): ProjectView | undefined {
  return thread?.project === undefined ? undefined : projects.find((each) => each.id === thread.project);
}

export function useModelListing(state: ChromeSnapshot, includeHidden = false, favoritesOnly = false): { listing: ModelListing | undefined; refresh: () => void; reload: () => Promise<ModelListing>; error: string } {
  const [listing, setListing] = useState<ModelListing>();
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((value) => value + 1), []);
  const request = useCallback(async () => await workspace.actions.run("list_models", { include_hidden: includeHidden, ...(favoritesOnly ? { favorites_only: true } : {}) }), [includeHidden, favoritesOnly]);
  useEffect(() => {
    if (state.status !== "ready" || state.character === null) return;
    let alive = true;
    request()
      .then((result) => { if (alive) { setListing(result); setError(""); } })
      .catch((failure: unknown) => { if (alive) setError(errorText(failure)); });
    return () => { alive = false; };
  }, [state.status, state.character, state.thread, request, version]);
  const reload = useCallback(async () => { const result = await request(); setListing(result); setError(""); return result; }, [request]);
  return { listing, refresh, reload, error };
}

interface PendingModel { character: string | null; thread: string | null; model: string | null; attempt: number }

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

export function usePendingModel(state: Pick<ChromeSnapshot, "character" | "thread">): { model: string | null } | undefined {
  const pending = useSyncExternalStore(pendingModels.subscribe, pendingModels.getSnapshot);
  return pending !== null && pending.character === state.character && pending.thread === state.thread ? { model: pending.model } : undefined;
}

let lastListing: { character: string | null; listing: ModelListing } | undefined;

export function useModelPicking(): [boolean, (picking: boolean) => void] {
  const [picking, setPicking] = useState(false);
  useEffect(() => {
    if (takeConversationDialog(["model"]) === "model") setPicking(true);
    const open = (event: Event) => { if ((event as CustomEvent<string>).detail === "model") { event.preventDefault(); setPicking(true); } };
    addEventListener(CONVERSATION_DIALOG_EVENT, open);
    return () => removeEventListener(CONVERSATION_DIALOG_EVENT, open);
  }, []);
  return [picking, setPicking];
}

export function ModelChip({ state }: { state: ChromeSnapshot }) {
  const { listing, reload } = useModelListing(state);
  const [picking, setPicking] = useModelPicking();
  const pending = usePendingModel(state);
  if (listing !== undefined) lastListing = { character: state.character, listing };
  const known = listing ?? (lastListing?.character === state.character ? lastListing.listing : undefined);
  const shown = pending === undefined ? known?.active : pending.model ?? known?.active;
  const changed = async () => { workspace.noteActiveModel((await reload()).active ?? null); };
  return <>
    <button type="button" className={`model-chip ${pending === undefined ? "" : "pending"}`} aria-label={`Chat model: ${shown ?? "unknown"}${pending === undefined ? "" : ", saving"}. Choose a model`} title={withKeys("Choose a model", currentBindings().model[0])} disabled={state.status !== "ready"} onClick={() => setPicking(true)}>
      <span className="mono">{known === undefined && pending === undefined ? "…" : shortModel(shown)}</span>{pending === undefined ? <Icon name="chevronUp" size={14} /> : <span className="spinner chip-spinner" aria-hidden="true" />}
    </button>
    {picking ? <ModelPicker state={state} close={() => setPicking(false)} changed={changed} /> : null}
  </>;
}

export function shortModel(name: string | null | undefined): string {
  if (name === null || name === undefined || name === "") return "No model";
  const index = name.indexOf(":");
  return index < 0 ? name : name.slice(index + 1);
}

export function flattenModels(listing: ModelListing | undefined): ModelSummary[] {
  if (listing === undefined) return [];
  return Object.values(listing.models).flat().sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.qualified_name.localeCompare(b.qualified_name));
}

export function targetLabel(target: ModelTarget, character: string | null): string {
  switch (target.kind) {
    case "thread": return target.id === undefined ? "This thread" : `Thread ${target.id}`;
    case "project": return `Project ${target.name}`;
    case "character": return `${character ?? "Character"}’s default`;
  }
}

async function applyModel(state: ChromeSnapshot, target: ModelTarget, model: string | null, includeHidden: boolean): Promise<void> {
  switch (target.kind) {
    case "thread": await workspace.actions.run("thread_model", { name: target.id ?? state.thread ?? "", model }); break;
    case "project": workspace.noteProjects((await workspace.actions.run("edit_project", { id: target.id, model })).projects); break;
    case "character":
      if (model === null) await workspace.actions.run("reset_model", {});
      else await workspace.actions.run("switch_model", { name: model, include_hidden: includeHidden });
      break;
  }
}

export function ModelPicker({ state, close, target: initial, changed, scopes = true, current, pick, title, within }: {
  state: ChromeSnapshot; close: () => void; target?: ModelTarget; changed?: () => void | Promise<void>; scopes?: boolean; current?: string | null; pick?: (model: string | null) => void; title?: string; within?: ProjectView | null;
}) {
  const [hidden, setHidden] = useState(false);
  const [favorites, setFavorites] = useState(false);
  const { listing, refresh, error } = useModelListing(state, hidden, favorites);
  const [query, setQuery] = useState("");
  const thread = state.threads.find((item) => item.id === state.thread);
  const project = threadProject(state.projects, thread);
  const projectScope: Extract<ModelTarget, { kind: "project" }> | undefined = project === undefined || project.archived !== undefined ? undefined : { kind: "project", id: project.id, name: project.name };
  const [target, setTarget] = useState<ModelTarget>(initial ?? { kind: "thread" });
  const subject = target.kind === "thread" && target.id !== undefined ? state.threads.find((item) => item.id === target.id) : thread;
  const inherited = within === undefined ? threadProject(state.projects, subject) : within;
  const [busy, setBusy] = useState(false);
  const [moved, setMoved] = useState<number | null>(null);
  const needle = query.trim().toLowerCase();
  const models = useMemo(() => flattenModels(listing).filter((model) => model.qualified_name.toLowerCase().includes(needle) || model.name.toLowerCase().includes(needle)), [listing, needle]);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { setMoved(null); }, [needle, favorites, hidden]);
  const active = current !== undefined ? current : listing?.active ?? null;
  const first = needle === "" ? models.findIndex((model) => model.qualified_name === active) : 0;
  const focused = Math.max(0, Math.min(moved ?? first, models.length - 1));
  useEffect(() => { list.current?.querySelector(`[data-index="${String(focused)}"]`)?.scrollIntoView({ block: "nearest" }); }, [focused, listing]);
  const chosenToast = (model: string | null) => model === null ? `${targetLabel(target, state.character)} now uses the default model` : `${targetLabel(target, state.character)} now uses ${shortModel(model)}`;
  const chooseForChat = (model: string | null) => {
    const attempt = ++pendingAttempts;
    pendingModels.set({ character: state.character, thread: state.thread, model, attempt });
    close();
    void (async () => {
      try {
        await applyModel(state, target, model, hidden);
        await workspace.refreshThreads();
        await changed?.();
        toasts.show(chosenToast(model));
      } catch (failure) { toasts.show(errorText(failure), "error"); }
      finally { if (pendingModels.getSnapshot()?.attempt === attempt) pendingModels.set(null); }
    })();
  };
  const choose = async (model: string | null) => {
    if (pick !== undefined) { pick(model); close(); return; }
    if ((target.kind === "thread" && (target.id ?? state.thread) === state.thread) || target.kind === "character" || (target.kind === "project" && thread?.chat_model === undefined)) { chooseForChat(model); return; }
    setBusy(true);
    try {
      await applyModel(state, target, model, hidden);
      await changed?.();
      toasts.show(chosenToast(model));
      close();
    } catch (failure) { toasts.show(errorText(failure), "error"); } finally { setBusy(false); }
  };
  const [stars, setStars] = useState<ReadonlyMap<string, boolean>>(new Map());
  const starred = (model: ModelSummary) => stars.get(model.qualified_name) ?? model.favorite;
  const favorite = async (model: ModelSummary) => {
    const next = !starred(model);
    setStars(new Map(stars).set(model.qualified_name, next));
    try { await workspace.actions.run("favorite_model", { name: model.qualified_name, favorite: next }); refresh(); }
    catch (failure) {
      setStars((known) => { const reverted = new Map(known); reverted.delete(model.qualified_name); return reverted; });
      toasts.show(errorText(failure), "error");
    }
  };
  const resettable = pick !== undefined || target.kind === "character"
    || (target.kind === "thread" ? subject?.chat_model !== undefined : state.projects.find((each) => each.id === target.id)?.chat_model !== undefined);
  const resetLabel = target.kind === "character" ? "Use default model"
    : target.kind === "thread" && inherited?.chat_model !== undefined ? `Use ${inherited.name}’s model` : `Use ${state.character ?? "the character"}’s default`;
  return <Dialog title={title ?? (scopes ? "Choose a model" : target.kind === "project" ? `Model for project ${target.name}` : `Model for ${targetLabel(target, state.character).toLowerCase()}`)} close={close} wide>
    {scopes ? <div className="segmented" role="radiogroup" aria-label="Apply to" onKeyDown={radioKeys}>
      <button type="button" role="radio" aria-checked={target.kind === "thread"} onClick={() => setTarget({ kind: "thread" })}>This thread</button>
      {projectScope === undefined ? null : <button type="button" role="radio" aria-checked={target.kind === "project"} onClick={() => setTarget(projectScope)}>This project</button>}
      <button type="button" role="radio" aria-checked={target.kind === "character"} onClick={() => setTarget({ kind: "character" })}>{state.character ?? "Character"}’s default</button>
    </div> : null}
    <p className="form-text">Active model: <span className="mono">{active ?? "default"}</span>.</p>
    <div className="picker-tools">
      <label className="sidebar-search picker-search"><Icon name="search" size={16} /><input type="search" data-autofocus aria-label="Search models" placeholder="Search models" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => {
        if (models.length === 0) return;
        const next = pickStep(event.key, focused, models.length);
        if (next !== undefined) { event.preventDefault(); setMoved(next); }
        else if (event.key === "Enter" && !busy) { event.preventDefault(); const picked = models[focused]; if (picked !== undefined) void choose(picked.qualified_name); }
      }} /></label>
      <label className="check"><input type="checkbox" checked={favorites} onChange={(event) => setFavorites(event.target.checked)} />Favorites</label>
      <label className="check"><input type="checkbox" checked={hidden} onChange={(event) => setHidden(event.target.checked)} />Show hidden</label>
    </div>
    {error === "" ? null : <p className="form-error" role="alert">{error}</p>}
    <div className="picker-list" role="listbox" aria-label="Models" ref={list}>
      {resettable ? <button type="button" className="picker-item" disabled={busy} onClick={() => void choose(null)}><span className="picker-name">{resetLabel}</span></button> : null}
      {listing === undefined ? <div className="picker-empty"><Spinner label="Loading models" /></div> : models.length === 0 ? <p className="picker-empty">{favorites ? "No favorite models yet. Star a model to add it." : "No models match."}</p> : models.map((model, index) =>
        <div key={model.qualified_name} className={`picker-row ${model.qualified_name === active ? "on" : ""}${index === focused ? " focused" : ""}`} data-index={index}>
          <button type="button" role="option" aria-selected={model.qualified_name === active} className="picker-item" disabled={busy} onMouseEnter={() => setMoved(index)} onClick={() => void choose(model.qualified_name)}>
            <span className="picker-name mono">{model.qualified_name}</span>
            {model.name !== model.model_id ? <span className="picker-detail">{model.name}</span> : null}
            {model.hidden ? <span className="tag muted-tag">hidden</span> : null}
            {model.qualified_name === active ? <Icon name="check" size={16} className="picker-check" /> : null}
          </button>
          <IconButton icon="star" label={starred(model) ? `Remove ${model.qualified_name} from favorites` : `Add ${model.qualified_name} to favorites`} className={starred(model) ? "favorite" : ""} onClick={() => void favorite(model)} />
        </div>)}
    </div>
  </Dialog>;
}
