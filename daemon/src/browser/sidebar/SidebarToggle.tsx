import { IconButton } from "../ui/controls.tsx";
import type { ChromeSnapshot } from "../workspace.ts";
import { threadsByCharacter, totalUnread } from "./order.ts";

export function unreadElsewhere(state: Pick<ChromeSnapshot, "threads" | "thread"> & Partial<Pick<ChromeSnapshot, "characters" | "character" | "allThreads">>): boolean {
  if (state.threads.some((thread) => thread.id !== state.thread && (thread.unread ?? 0) > 0)) return true;
  if (state.characters === undefined || state.allThreads === undefined) return false;
  return threadsByCharacter({ characters: state.characters, character: state.character ?? null, threads: state.threads, allThreads: state.allThreads })
    .some((each) => each.character !== state.character && totalUnread(each.threads) > 0);
}

export function SidebarToggle({ state, open, mobile, toggle }: { state: ChromeSnapshot; open: boolean; mobile: boolean; toggle: () => void }) {
  if (open) return null;
  const label = mobile ? "Open sidebar" : "Expand sidebar";
  const unread = unreadElsewhere(state);
  return <span className="sidebar-toggle">
    <IconButton icon={mobile ? "menu" : "panel"} label={unread ? `${label} (unread messages in another thread)` : label} onClick={toggle} />
    {unread ? <span className="unread-dot" aria-hidden="true" /> : null}
  </span>;
}
