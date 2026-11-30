import { useCallback, useMemo } from "react";
import { storedChanged } from "../stored.ts";
import { useStoredText } from "../ui/hooks.ts";
import { bindingsFrom, KEY_BINDINGS_KEY, storedBindings, type Bindings } from "./shortcuts.ts";

export function useKeyBindings(): [Bindings, (next: Bindings) => void] {
  const [stored, store] = useStoredText(KEY_BINDINGS_KEY, () => "");
  const bindings = useMemo(() => bindingsFrom(stored), [stored]);
  const change = useCallback((next: Bindings) => { store(storedBindings(next)); storedChanged(); }, [store]);
  return [bindings, change];
}
