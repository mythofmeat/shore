import { perform, usePinnedCharacters, workspace } from "../app/state.ts";
import { Avatar } from "../ui/avatar.tsx";
import type { ChromeSnapshot } from "../workspace.ts";
import { characterPicks, pinnedAmong } from "./characters.ts";
import { threadsByCharacter } from "./order.ts";

export function CharacterChoices({ state }: { state: ChromeSnapshot }) {
  const pinned = pinnedAmong(state.characters, usePinnedCharacters());
  const threads = new Map(threadsByCharacter(state).map((each) => [each.character, each.threads]));
  const picks = characterPicks(state.characters, (name) => threads.get(name) ?? [], pinned, "");
  return <ul className="character-choices" aria-label="Characters">{[...picks.pinned, ...picks.others].map(({ character: { name, avatar } }) => <li key={name}>
    <button type="button" className="button" disabled={state.status !== "ready"} onClick={() => perform(() => workspace.openCharacter(name))}><Avatar name={name} avatar={avatar} size={24} /><span className="palette-label">{name}</span></button>
  </li>)}</ul>;
}

export function ChooseCharacter({ state, className }: { state: ChromeSnapshot; className: string }) {
  if (state.characters.length === 0) return <p className={className}>No characters yet.</p>;
  return <><p className={className}>Choose a character</p><CharacterChoices state={state} /></>;
}
