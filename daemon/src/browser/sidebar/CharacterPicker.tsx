import { useEffect, useRef, useState } from "react";
import type { ChromeSnapshot } from "../workspace.ts";
import { navigate } from "../app/route.ts";
import { perform, pinnedCharacters, usePinnedCharacters, workspace } from "../app/state.ts";
import { Avatar } from "../ui/avatar.tsx";
import { Dialog, IconButton } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import { characterPicks, pinnedAmong, type CharacterPick } from "./characters.ts";
import { threadsByCharacter } from "./order.ts";
import { rowTime, useNow } from "./row_time.ts";
import { UnreadBadge } from "./ThreadRow.tsx";

export function CharacterPicker({ state, close }: { state: ChromeSnapshot; close: () => void }) {
  const pinned = pinnedAmong(state.characters, usePinnedCharacters());
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const now = useNow();
  const threads = new Map(threadsByCharacter(state).map((each) => [each.character, each.threads]));
  const picks = characterPicks(state.characters, (name) => threads.get(name) ?? [], pinned, query);
  const flat = [...picks.pinned, ...picks.others];
  const current = Math.min(active, Math.max(flat.length - 1, 0));
  useEffect(() => { list.current?.querySelector(`[data-index="${String(current)}"]`)?.scrollIntoView({ block: "nearest" }); }, [current]);
  const open = (name: string) => {
    close();
    navigate({ view: "chat" });
    if (name !== state.character) perform(() => workspace.openCharacter(name));
  };
  const row = (pick: CharacterPick, index: number) => {
    const { name, avatar } = pick.character;
    const time = pick.lastActive === undefined ? undefined : rowTime(pick.lastActive, now);
    return <div key={name} role="listitem" data-index={index} className={`character-pick ${index === current ? "on" : ""}`} onMouseMove={() => setActive(index)}>
      <button type="button" className="character-pick-open" aria-current={name === state.character ? "true" : undefined} onClick={() => open(name)}>
        <Avatar name={name} avatar={avatar} size={26} /><span className="palette-label">{name}</span>
        {pick.unread > 0 ? <UnreadBadge count={pick.unread} /> : null}
        {time === undefined ? null : <span className="palette-detail" title={time.title}>{time.text}</span>}
      </button>
      <IconButton icon="pin" size={16} className={`character-pin ${pick.pinned ? "on" : ""}`} label={pick.pinned ? `Unpin ${name}` : `Pin ${name}`} aria-pressed={pick.pinned} onClick={() => pinnedCharacters.toggle(name)} />
    </div>;
  };
  const section = (title: string, rows: readonly CharacterPick[], from: number) => rows.length === 0 ? null : <section className="character-picker-section" aria-label={title}>
    <h3 className="character-picker-heading">{title}</h3>
    <div role="list">{rows.map((pick, at) => row(pick, from + at))}</div>
  </section>;
  return <Dialog title="Characters" close={close}>
    <label className="sidebar-search picker-search"><Icon name="search" size={16} /><input type="search" data-autofocus aria-label="Search characters" placeholder="Search characters" value={query}
      onChange={(event) => { setQuery(event.target.value); setActive(0); }}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown") { event.preventDefault(); setActive(Math.min(current + 1, flat.length - 1)); }
        if (event.key === "ArrowUp") { event.preventDefault(); setActive(Math.max(current - 1, 0)); }
        if (event.key === "Enter") { event.preventDefault(); const pick = flat[current]; if (pick !== undefined) open(pick.character.name); }
      }} /></label>
    {pinned === null ? <p className="character-picker-note">No characters are pinned, so all characters appear in the sidebar menu. Pin characters to filter the menu.</p> : null}
    <div className="palette-list character-picker" ref={list}>
      {flat.length === 0 ? <p className="picker-empty">No characters match.</p> : null}
      {section("Pinned", picks.pinned, 0)}
      {section("Recent", picks.others, picks.pinned.length)}
    </div>
  </Dialog>;
}
