import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { WakesView } from "../../protocol/operations.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { errorText, workspace } from "../app/state.ts";

export interface KeptWakes { character: string | null; view: WakesView | undefined; error: string }

export const WAKES_EVERY_MS = 20_000;
export const WAKES_RUNNING_EVERY_MS = 5_000;
export const WAKES_PRESSED_EVERY_MS = 2_000;
export const WAKES_PRESSED_FOR_MS = 30_000;
const TICK_MS = 1_000;

const NOTHING: KeptWakes = { character: null, view: undefined, error: "" };
let kept = NOTHING;
let asking: { character: string; done: Promise<void> } | undefined;
let askedAt: number | undefined;
let pressedAt: number | undefined;
const listeners = new Set<() => void>();

function keep(next: KeptWakes): void {
  kept = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function forgetWakes(): void {
  asking = undefined;
  askedAt = undefined;
  pressedAt = undefined;
  keep(NOTHING);
}

export async function refreshWakes(character: string, now = Date.now()): Promise<void> {
  if (asking?.character === character) return await asking.done;
  askedAt = now;
  const done = workspace.actions.run("wakes", {}).then(
    (view) => { if (view.character === character) keep({ character, view, error: "" }); },
    (failure: unknown) => { keep({ character, view: kept.character === character ? kept.view : undefined, error: errorText(failure) }); },
  ).finally(() => { if (asking?.done === done) asking = undefined; });
  asking = { character, done };
  await done;
}

export function lookEvery(everyMs: number, whileRunningMs: number, running: boolean, pressedAgoMs: number | undefined): number {
  if (pressedAgoMs !== undefined && pressedAgoMs < WAKES_PRESSED_FOR_MS) return Math.min(everyMs, WAKES_PRESSED_EVERY_MS);
  return running ? Math.min(everyMs, whileRunningMs) : everyMs;
}

export function lookAgain(character: string, everyMs: number, whileRunningMs: number, now = Date.now()): boolean {
  const running = kept.character === character && kept.view !== undefined && kept.view.running !== null;
  if (askedAt !== undefined && now - askedAt < lookEvery(everyMs, whileRunningMs, running, pressedAt === undefined ? undefined : now - pressedAt)) return false;
  void refreshWakes(character, now);
  return true;
}

export function useWakes(state: Pick<ChromeSnapshot, "character" | "status">, everyMs = WAKES_EVERY_MS, whileRunningMs = everyMs): { view: WakesView | undefined; error: string; refresh: () => Promise<void> } {
  const shown = useSyncExternalStore(subscribe, () => kept);
  const character = state.character;
  const ready = state.status === "ready";
  useEffect(() => {
    if (character === null || !ready) return;
    void refreshWakes(character);
    const timer = setInterval(() => { lookAgain(character, everyMs, whileRunningMs); }, TICK_MS);
    return () => { clearInterval(timer); };
  }, [character, ready, everyMs, whileRunningMs]);
  const refresh = useCallback(async () => {
    if (character === null) return;
    pressedAt = Date.now();
    if (asking !== undefined) await asking.done;
    await refreshWakes(character);
  }, [character]);
  const own = shown.character === character ? shown : NOTHING;
  return { view: own.view, error: own.error, refresh };
}
