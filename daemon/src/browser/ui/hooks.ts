import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { rememberFocus } from "./focus.ts";
import { readStored, subscribeStored, writeStored } from "../stored.ts";

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback((listener: () => void) => {
    const list = matchMedia(query);
    list.addEventListener("change", listener);
    return () => list.removeEventListener("change", listener);
  }, [query]);
  return useSyncExternalStore(subscribe, () => matchMedia(query).matches);
}

function watchFocus(listener: () => void): () => void {
  addEventListener("focus", listener);
  addEventListener("blur", listener);
  return () => {
    removeEventListener("focus", listener);
    removeEventListener("blur", listener);
  };
}

export function useWindowFocused(): boolean {
  return useSyncExternalStore(watchFocus, () => document.hasFocus());
}

export function useStoredFlag(key: string, fallback: boolean): [boolean, (value: boolean) => void] {
  const [value, setValue] = useState(() => { const stored = readStored(key); return stored === null ? fallback : stored === "true"; });
  useEffect(() => subscribeStored(() => { const stored = readStored(key); if (stored !== null) setValue(stored === "true"); }), [key]);
  const update = useCallback((next: boolean) => { setValue(next); writeStored(key, String(next)); }, [key]);
  return [value, update];
}

export function useStoredText(key: string, fallback: () => string): [string, (value: string) => void] {
  const [value, setValue] = useState(() => readStored(key) ?? fallback());
  useEffect(() => subscribeStored(() => { const stored = readStored(key); if (stored !== null) setValue(stored); }), [key]);
  const update = useCallback((next: string) => { setValue(next); writeStored(key, next); }, [key]);
  return [value, update];
}

export function useReturnedFocus(): void {
  useEffect(() => rememberFocus(), []);
}

export function useCloseRequest(active: boolean, close: () => void): void {
  const closing = useRef(close);
  closing.current = close;
  useEffect(() => {
    if (!active || typeof CloseWatcher === "undefined") return;
    const watcher = new CloseWatcher();
    watcher.onclose = () => { closing.current(); };
    return () => { watcher.destroy(); };
  }, [active]);
}

export function useEscape(active: boolean, action: () => void): void {
  useEffect(() => {
    if (!active) return;
    const handler = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented && document.querySelector("dialog[open]") === null) action(); };
    addEventListener("keydown", handler);
    return () => removeEventListener("keydown", handler);
  }, [active, action]);
}
