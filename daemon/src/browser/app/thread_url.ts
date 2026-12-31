import { useEffect, useRef } from "react";
import { threadInPath, threadPath, type ThreadPlace } from "../../util/thread_address.ts";
import { readStored, writeStored } from "../stored.ts";
import { perform, PLACE_KEY, workspace } from "./state.ts";
import { toasts } from "../ui/toast.tsx";
import { noteVisit } from "./recent.ts";
import type { ChromeSnapshot } from "../workspace.ts";

function sayWhatIsMissing(asked: ThreadPlace | undefined, character: string, thread: string | null): void {
  if (asked === undefined) return;
  toasts.show(asked.character === character ? `Thread “${asked.thread}” not found for ${character}; opened ${thread ?? "main"} instead.` : `Character “${asked.character}” not found; opened ${character} instead.`, "error");
}

export function useThreadUrl({ character, thread, characters, opening, status }: Pick<ChromeSnapshot, "character" | "thread" | "characters" | "opening" | "status">): void {
  const settled = opening === null;
  const shown = useRef<string | null>(null);
  const looked = useRef(false);
  useEffect(() => {
    if (status !== "ready" || looked.current) return;
    looked.current = true;
    const there = (place: ThreadPlace | undefined) => characters.some((each) => each.name === place?.character);
    const asked = threadInPath(location.pathname);
    if (character !== null || asked === undefined || there(asked)) return;
    const last = threadInPath(readStored(PLACE_KEY) ?? "");
    const [first] = characters;
    if (last !== undefined && there(last)) perform(() => workspace.openThreadIn(last.character, last.thread));
    else if (first !== undefined) perform(() => workspace.openCharacter(first.name));
  }, [status]);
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
