import type { ThreadView } from "../../protocol/ThreadView.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { totalUnread } from "./order.ts";

type Character = ChromeSnapshot["characters"][number];

export function pinnedAmong(characters: readonly Character[], pinned: readonly string[] | null): ReadonlySet<string> | null {
  if (pinned === null) return null;
  const known = new Set(characters.map((character) => character.name));
  const kept = pinned.filter((name) => known.has(name));
  return kept.length === 0 ? null : new Set(kept);
}

export function sidebarCharacters(characters: readonly Character[], pinned: ReadonlySet<string> | null, open: string | null): { shown: Character[]; hidden: Character[] } {
  if (pinned === null) return { shown: [...characters], hidden: [] };
  const shown: Character[] = [];
  const hidden: Character[] = [];
  for (const character of characters) (pinned.has(character.name) || character.name === open ? shown : hidden).push(character);
  return { shown, hidden };
}

export function lastActive(threads: readonly ThreadView[]): string | undefined {
  let latest: string | undefined;
  for (const thread of threads) {
    if (thread.last_active !== undefined && (latest === undefined || Date.parse(thread.last_active) > Date.parse(latest))) latest = thread.last_active;
  }
  return latest;
}

export interface CharacterPick { character: Character; pinned: boolean; unread: number; lastActive: string | undefined }

export function characterPicks(
  characters: readonly Character[],
  threadsOf: (name: string) => readonly ThreadView[],
  pinned: ReadonlySet<string> | null,
  query: string,
): { pinned: CharacterPick[]; others: CharacterPick[] } {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const picks = characters
    .filter((character) => words.every((word) => character.name.toLowerCase().includes(word)))
    .map((character) => {
      const threads = threadsOf(character.name);
      return { character, pinned: pinned?.has(character.name) === true, unread: totalUnread(threads), lastActive: lastActive(threads) };
    });
  const latest = (pick: CharacterPick) => pick.lastActive === undefined ? -Infinity : Date.parse(pick.lastActive);
  return {
    pinned: picks.filter((pick) => pick.pinned),
    others: picks.filter((pick) => !pick.pinned).sort((a, b) => latest(a) === latest(b) ? 0 : latest(a) < latest(b) ? 1 : -1),
  };
}
