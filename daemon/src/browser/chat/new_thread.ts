import { useSyncExternalStore } from "react";
import type { DraftContent } from "../drafts.ts";
import { browserDraft } from "../drafts.ts";
import { replaceRoute } from "../app/route.ts";
import { parseRoute } from "../app/routing.ts";
import { workspace } from "../app/state.ts";
import { threadPath } from "../../util/thread_address.ts";
import { restoredDraft } from "../request_forms.ts";
import { threadIdFromText } from "../../util/thread_names.ts";

const firstMessages = new Set<string>();

export interface NewThreadChoice { model?: string; effort?: string }

const NO_CHOICE: NewThreadChoice = {};

class NewThreadChoices {
  readonly #choices = new Map<string, NewThreadChoice>();
  readonly #listeners = new Set<() => void>();
  #starting = 0;
  get starting(): boolean { return this.#starting > 0; }
  async whileStarting(work: () => Promise<void>): Promise<void> {
    this.#starting += 1;
    this.#told();
    try { await work(); } finally { this.#starting -= 1; this.#told(); }
  }
  #told(): void { for (const listener of this.#listeners) listener(); }
  subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  of(character: string): NewThreadChoice { return this.#choices.get(character) ?? NO_CHOICE; }
  set(character: string, choice: NewThreadChoice): void {
    if (choice.model === undefined && choice.effort === undefined) this.#choices.delete(character);
    else this.#choices.set(character, choice);
    this.#told();
  }
}

export const newThreadChoices = new NewThreadChoices();

export function useNewThreadChoice(character: string): NewThreadChoice {
  return useSyncExternalStore(newThreadChoices.subscribe, () => newThreadChoices.of(character));
}

export function newThreadDraft(character: string, project?: string): string {
  return project === undefined ? JSON.stringify([character, null, "new"]) : JSON.stringify([character, null, "new", project]);
}

export async function chooseProject(character: string, from: string | undefined, to: string | undefined): Promise<void> {
  if (from === to) return;
  const here = browserDraft(newThreadDraft(character, from));
  const there = browserDraft(newThreadDraft(character, to));
  const [typed, kept] = await Promise.all([here.load(), there.load()]);
  const moving = typed.text !== "" || typed.images.length > 0;
  const saved = moving ? there.save(restoredDraft(typed, kept)) : undefined;
  replaceRoute(to === undefined ? { view: "new" } : { view: "new", project: to });
  if (saved === undefined) return;
  await saved;
  await here.save({ text: "", images: [] });
}

export function hasFirstMessage(conversation: string): boolean {
  return firstMessages.has(conversation);
}

export function takeFirstMessage(conversation: string): boolean {
  return firstMessages.delete(conversation);
}

export function newThreadId(text: string, taken: readonly string[]): string {
  return threadIdFromText(text, taken);
}

async function createThread(text: string, taken: readonly string[], options: { project?: string; model?: string; include_hidden?: boolean }): Promise<string> {
  const create = async (id: string): Promise<string> => {
    await workspace.actions.run("create_thread", { name: id, auto_label: true, ...options });
    return id;
  };
  const id = newThreadId(text, taken);
  try { return await create(id); } catch (error) {
    const listing = await workspace.actions.run("list_threads", {}).catch(() => undefined);
    const free = listing === undefined ? id : newThreadId(text, listing.threads.map((thread) => thread.id));
    if (free === id) throw error;
    return await create(free);
  }
}

export async function startThread(character: string, draft: DraftContent, taken: readonly string[], project?: string): Promise<void> {
  const choice = newThreadChoices.of(character);
  const id = await createThread(draft.text, taken, { ...(project === undefined ? {} : { project }), ...(choice.model === undefined ? {} : { model: choice.model, include_hidden: true }) });
  if (choice.effort !== undefined) await workspace.actions.run("thread_effort", { name: id, effort: choice.effort });
  newThreadChoices.set(character, {});
  const conversation = JSON.stringify([character, id]);
  await browserDraft(conversation).save(draft);
  firstMessages.add(conversation);
  const before = parseRoute(location.hash);
  const from = location.pathname;
  replaceRoute(before, threadPath(character, id));
  try {
    await workspace.openThread(id);
  } catch (error) {
    firstMessages.delete(conversation);
    replaceRoute(before, from);
    throw error;
  }
  if (parseRoute(location.hash).view === "new") replaceRoute({ view: "chat" });
  await browserDraft(newThreadDraft(character, project)).save({ text: "", images: [] });
}
