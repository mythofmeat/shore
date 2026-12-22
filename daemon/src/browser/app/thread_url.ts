import { useEffect, useRef } from "react";
import { required } from "../../util/required.ts";
import { writeStored } from "../stored.ts";
import { perform, PLACE_KEY, workspace } from "./state.ts";
import { toasts } from "../ui/toast.tsx";
import { noteVisit } from "./recent.ts";

export interface ThreadPlace { character: string; thread: string }

export function threadPath(character: string, thread: string | null): string {
  return `/workspace/${encodeURIComponent(character)}/${encodeURIComponent(thread ?? "main")}`;
}

export function threadInPath(path: string): ThreadPlace | undefined {
  const match = /^\/workspace\/([^/]+)\/([^/]+)$/.exec(path);
  if (match === null) return undefined;
  return { character: decodeURIComponent(required(match[1])), thread: decodeURIComponent(required(match[2])) };
}

function sayWhatIsMissing(asked: ThreadPlace | undefined, character: string, thread: string | null): void {
  if (asked === undefined) return;
  toasts.show(asked.character === character ? `Thread “${asked.thread}” not found for ${character}; opened ${thread ?? "main"} instead.` : `Character “${asked.character}” not found; opened ${character} instead.`, "error");
}

export function useThreadUrl(character: string | null, thread: string | null, settled: boolean): void {
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (character === null || !settled) return;
    noteVisit(character, thread ?? "main");
    const path = threadPath(character, thread);
    writeStored(PLACE_KEY, path);
    const first = shown.current === null;
    const switched = shown.current === location.pathname;
    shown.current = path;
    if (location.pathname === path) return;
    if (first) sayWhatIsMissing(threadInPath(location.pathname), character, thread);
    if (switched) history.pushState(null, "", path + location.hash);
    else history.replaceState(history.state, "", path + location.hash);
  }, [character, thread, settled]);
  useEffect(() => {
    const moved = () => {
      const place = threadInPath(location.pathname);
      if (place !== undefined) perform(() => workspace.openThreadIn(place.character, place.thread));
    };
    addEventListener("popstate", moved);
    return () => { removeEventListener("popstate", moved); };
  }, []);
}
