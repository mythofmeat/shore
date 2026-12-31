import type { ResolvedModel } from "../config/models.ts";
import { claudeVersion } from "../llm/claude_version.ts";
import { keepSnapshotFile, KEPT_PROMPTS } from "./deferred_edits.ts";

export interface PromptPartText {
  label: string;
  content: string;
}

export interface KeptPrompt {
  written: string;
  parts: PromptPartText[];
  told?: { note: string; parts: PromptPartText[] };
}

export function keepsItsPrompt(resolved: Pick<ResolvedModel, "modelId">): boolean {
  return claudeVersion(resolved.modelId) !== undefined;
}

export function keptPromptIn(snapshot: ReadonlyMap<string, string>, resolved: Pick<ResolvedModel, "modelId" | "providerKey">): KeptPrompt | undefined {
  const kept = keepsItsPrompt(resolved) ? snapshot.get(`${KEPT_PROMPTS}${resolved.providerKey}`) : undefined;
  if (kept === undefined) return undefined;
  const { extra = [], ...prompt } = JSON.parse(kept) as KeptPrompt & { extra?: { label: string; text: string }[] };
  return { ...prompt, parts: [...prompt.parts, ...extra.map(({ label, text }) => ({ label, content: text }))] };
}

export function keepPrompt(characterDataDir: string, thread: string, resolved: Pick<ResolvedModel, "providerKey">, kept: KeptPrompt): void {
  keepSnapshotFile(characterDataDir, thread, `${KEPT_PROMPTS}${resolved.providerKey}`, JSON.stringify(kept));
}
