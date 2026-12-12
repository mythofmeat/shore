import { useState, useSyncExternalStore } from "react";
import type { Message } from "../../protocol/types.ts";
import type { ThreadView } from "../../protocol/operations.ts";
import { errorText, useWorkspaceValue, workspace } from "../app/state.ts";
import { sortThreads } from "../sidebar/order.ts";
import { threadLabel } from "../sidebar/Sidebar.tsx";
import { namedThread } from "../sidebar/thread_names.ts";
import { Dialog } from "../ui/controls.tsx";
import { readStored, writeStored } from "../stored.ts";
import { useWakes } from "../wakes/store.ts";

export interface Responding { feed: string; label: string; msg_id: string; excerpt: string }

const EXCERPT_CHARS = 160;
const NEW_THREAD = "\u0000new";

export function excerptOf(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= EXCERPT_CHARS ? line : `${line.slice(0, EXCERPT_CHARS - 1).trimEnd()}…`;
}

export const RESPONDING_KEY = "shore.responding";

function isResponding(value: unknown): value is Responding {
  const note = (value ?? {}) as Record<string, unknown>;
  return ["feed", "label", "msg_id", "excerpt"].every((field) => typeof note[field] === "string");
}

function storedNotes(): Map<string, Responding> {
  try {
    const parsed: unknown = JSON.parse(readStored(RESPONDING_KEY) ?? "{}");
    return new Map(Object.entries(parsed ?? {}).filter((entry): entry is [string, Responding] => isResponding(entry[1])));
  } catch {
    return new Map();
  }
}

export class RespondingStore {
  #kept: Map<string, Responding> | undefined;
  #listeners = new Set<() => void>();
  #key(character: string | null, thread: string | null): string { return JSON.stringify([character, thread]); }
  get #by(): Map<string, Responding> { return this.#kept ??= storedNotes(); }
  subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  of(character: string | null, thread: string | null): Responding | undefined { return this.#by.get(this.#key(character, thread)); }
  set(character: string, thread: string, responding: Responding): void { this.#by.set(this.#key(character, thread), responding); this.#changed(); }
  clear(character: string | null, thread: string | null, msgId?: string): void {
    const key = this.#key(character, thread);
    if (msgId !== undefined && this.#by.get(key)?.msg_id !== msgId) return;
    if (this.#by.delete(key)) this.#changed();
  }
  #changed(): void {
    writeStored(RESPONDING_KEY, JSON.stringify(Object.fromEntries(this.#by)));
    for (const listener of this.#listeners) listener();
  }
}

export const responding = new RespondingStore();

export function useResponding(character: string | null, thread: string | null): Responding | undefined {
  return useSyncExternalStore(responding.subscribe, () => responding.of(character, thread));
}

export function chatThreads(threads: readonly ThreadView[]): ThreadView[] {
  return sortThreads(threads).filter((thread) => thread.wakes !== true && thread.feed !== true && thread.archived === undefined);
}

export function RespondDialog({ message, feed, character, close }: { message: Pick<Message, "msg_id" | "content">; feed: ThreadView; character: string; close: () => void }) {
  const status = useWorkspaceValue((live) => live.status);
  const threads = useWorkspaceValue((live) => live.threads);
  const { view } = useWakes({ character, status });
  const places = chatThreads(threads);
  const [target, setTarget] = useState(places[0]?.id ?? NEW_THREAD);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const label = threadLabel(feed);
  const schedule = view?.schedules.find((each) => each.thread === feed.id);
  const opening = target === NEW_THREAD;
  const submit = async () => {
    setBusy(true); setError("");
    try {
      let thread = target;
      if (opening) {
        const named = namedThread(name, threads.map((each) => each.id));
        const pins = schedule?.prompt_files ?? [];
        await workspace.actions.run("create_thread", { name: named.id, ...(named.label === undefined ? {} : { label: named.label }), ...(pins.length === 0 ? {} : { pins }), from_schedule: feed.id });
        thread = named.id;
      }
      responding.set(character, thread, { feed: feed.id, label, msg_id: message.msg_id, excerpt: excerptOf(message.content) });
      await workspace.openThread(thread);
      close();
    } catch (failure) { setError(errorText(failure)); } finally { setBusy(false); }
  };
  return <Dialog title="Respond in…" close={close}>
    <form className="form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <blockquote className="respond-quote">{excerptOf(message.content)}</blockquote>
      <p className="muted">{`You can’t write in “${label}”. Answer in a chat thread instead: ${character} sees this message quoted with yours, and the next time “${label}” runs it is told what you said and how it was answered.`}</p>
      <label className="field"><span>Answer in</span>
        <select className="input" data-autofocus value={target} onChange={(event) => setTarget(event.target.value)}>
          {places.map((thread) => <option key={thread.id} value={thread.id}>{thread.home ? `${threadLabel(thread)} (home)` : threadLabel(thread)}</option>)}
          <option value={NEW_THREAD}>A new thread…</option>
        </select>
      </label>
      {opening ? <label className="field"><span>Name of the new thread</span><input className="input" placeholder="e.g. About the morning check" value={name} onChange={(event) => setName(event.target.value)} /></label> : null}
      {opening && schedule !== undefined ? <p className="muted">{`It keeps ${schedule.prompt_files.length === 1 ? "the schedule’s file" : "the schedule’s file and the files it names"} in its prompt: ${schedule.prompt_files.join(", ")}`}</p> : null}
      {error === "" ? null : <p className="form-error" role="alert">{error}</p>}
      <div className="form-actions"><button type="button" className="button" onClick={close}>Cancel</button><button type="submit" className="button primary" disabled={busy || (opening && name.trim() === "")}>{busy ? "Opening…" : opening ? "Create and respond" : "Respond"}</button></div>
    </form>
  </Dialog>;
}
