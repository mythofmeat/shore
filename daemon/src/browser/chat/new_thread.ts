import { useSyncExternalStore } from "react";
import type { DraftContent } from "../drafts.ts";
import { browserDraft } from "../drafts.ts";
import { navigate } from "../app/route.ts";
import { routeHash } from "../app/routing.ts";
import { workspace } from "../app/state.ts";
import { threadIdFor } from "../sidebar/thread_names.ts";

const ID_WORDS = 5;

const firstMessages = new Set<string>();

export interface NewThreadChoice { model?: string; effort?: string }

const NO_CHOICE: NewThreadChoice = {};

class NewThreadChoices {
  readonly #choices = new Map<string, NewThreadChoice>();
  readonly #listeners = new Set<() => void>();
  subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  of(character: string): NewThreadChoice { return this.#choices.get(character) ?? NO_CHOICE; }
  set(character: string, choice: NewThreadChoice): void {
    if (choice.model === undefined && choice.effort === undefined) this.#choices.delete(character);
    else this.#choices.set(character, choice);
    for (const listener of this.#listeners) listener();
  }
}

export const newThreadChoices = new NewThreadChoices();

export function useNewThreadChoice(character: string): NewThreadChoice {
  return useSyncExternalStore(newThreadChoices.subscribe, () => newThreadChoices.of(character));
}

export function newThreadDraft(character: string): string {
  return JSON.stringify([character, null, "new"]);
}

export function takeFirstMessage(conversation: string): boolean {
  return firstMessages.delete(conversation);
}

export function newThreadId(text: string, taken: readonly string[]): string {
  return threadIdFor(text.trim().split(/\s+/u).slice(0, ID_WORDS).join(" "), taken);
}

export async function startThread(character: string, draft: DraftContent, taken: readonly string[]): Promise<void> {
  const id = newThreadId(draft.text, taken);
  const choice = newThreadChoices.of(character);
  await workspace.actions.run("create_thread", { name: id, auto_label: true, ...(choice.model === undefined ? {} : { model: choice.model }) });
  if (choice.effort !== undefined) await workspace.actions.run("thread_effort", { name: id, effort: choice.effort });
  newThreadChoices.set(character, {});
  const conversation = JSON.stringify([character, id]);
  await browserDraft(conversation).save(draft);
  firstMessages.add(conversation);
  try {
    await workspace.openThread(id);
  } catch (error) {
    firstMessages.delete(conversation);
    throw error;
  }
  if (location.hash === routeHash({ view: "new" })) navigate({ view: "chat" });
  await browserDraft(newThreadDraft(character)).save({ text: "", images: [] });
}
