import { useLayoutEffect, useRef, useState } from "react";
import { openTagDialog } from "../app/intents.ts";
import { PointMenu } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import { ON_HOLD, type ThreadFilter } from "./order.ts";
import { useRowMenu } from "./row_menu.ts";

export interface ChipView { filter: ThreadFilter; label: string; unread: boolean }

const CHIP_GAP = 6;

export function chipsShown(widths: readonly number[], room: number, more: number, chosen: number): number[] {
  const all = widths.map((_, at) => at);
  const ends = widths.map((_, at) => widths.slice(0, at + 1).reduce((total, width) => total + width, 0) + at * CHIP_GAP);
  if (room <= 0 || (ends.at(-1) ?? 0) <= room) return all;
  const fits = ends.filter((end) => end + CHIP_GAP + more <= room).length;
  const shown = all.slice(0, Math.max(fits, 1));
  if (chosen < shown.length) return shown;
  return [...shown.slice(0, Math.max(shown.length - 1, 1)), chosen];
}

function Chip({ chip, chosen, ready, choose }: { chip: ChipView; chosen: boolean; ready: boolean; choose: () => void }) {
  const menu = useRowMenu();
  const tag = chip.filter !== null && chip.filter !== ON_HOLD ? chip.filter : undefined;
  return <>
    <button type="button" className={`chip ${chosen ? "on" : ""}`} aria-pressed={chosen} onClick={() => { if (!menu.swallowClick()) choose(); }} {...(tag === undefined ? {} : menu.handlers)}>
      {chip.filter === ON_HOLD ? <Icon name="pause" size={12} /> : null}
      <span className="chip-label">{chip.label}</span>
      {chip.unread && !chosen ? <><span className="chip-dot" aria-hidden="true" /><span className="sr-only">(unread)</span></> : null}
    </button>
    {tag === undefined || menu.at === null ? null : <PointMenu label={`Options for the tag ${tag}`} at={menu.at} close={menu.close} items={[
      { label: "Rename tag…", icon: "edit", onSelect: () => openTagDialog({ kind: "rename", tag }), disabled: !ready },
      { label: "Remove from every thread…", icon: "trash", onSelect: () => openTagDialog({ kind: "delete", tag }), disabled: !ready, danger: true },
    ]} />}
  </>;
}

export function TagChips({ chips, chosen, ready, expanded, choose, toggle }: {
  chips: readonly ChipView[]; chosen: ThreadFilter; ready: boolean; expanded: boolean; choose: (filter: ThreadFilter) => void; toggle: () => void;
}) {
  const ruler = useRef<HTMLDivElement>(null);
  const chosenAt = Math.max(chips.findIndex((chip) => chip.filter === chosen), 0);
  const [shown, setShown] = useState<readonly number[]>(() => chips.map((_, at) => at));
  const key = chips.map((chip) => chip.label).join("\u0000");
  useLayoutEffect(() => {
    const node = ruler.current;
    if (node === null) return;
    const measure = () => {
      const widths = [...node.querySelectorAll<HTMLElement>("[data-chip]")].map((each) => each.offsetWidth);
      const more = node.querySelector<HTMLElement>("[data-more]")?.offsetWidth ?? 0;
      const next = chipsShown(widths, node.clientWidth, more, chosenAt);
      setShown((now) => now.join() === next.join() ? now : next);
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [key, chosenAt]);
  const visible = expanded ? chips.map((_, at) => at) : shown.filter((at) => at < chips.length);
  const hidden = chips.length - visible.length;
  return <div className="chips-wrap">
    <div className={`chips ${expanded ? "expanded" : ""}`} role="group" aria-label="Show threads">
      {visible.map((at) => { const chip = chips[at]; return chip === undefined ? null : <Chip key={chip.label} chip={chip} chosen={chip.filter === chosen} ready={ready} choose={() => choose(chip.filter === chosen ? null : chip.filter)} />; })}
      {hidden > 0 ? <button type="button" className="chip more" aria-expanded={false} onClick={toggle} title={chips.filter((_, at) => !visible.includes(at)).map((chip) => chip.label).join(", ")}>
        {`+${String(hidden)}`}{chips.some((chip, at) => !visible.includes(at) && chip.unread) ? <><span className="chip-dot" aria-hidden="true" /><span className="sr-only">(unread)</span></> : null}
        <span className="sr-only">{hidden === 1 ? " more tag" : " more tags"}</span>
      </button> : null}
      {expanded && shown.length < chips.length ? <button type="button" className="chip more" aria-expanded onClick={toggle}>Fewer</button> : null}
    </div>
    <div className="chips ruler" ref={ruler} aria-hidden="true" inert>
      {chips.map((chip) => <span key={chip.label} className="chip" data-chip>{chip.filter === ON_HOLD ? <Icon name="pause" size={12} /> : null}<span className="chip-label">{chip.label}</span>{chip.unread ? <span className="chip-dot" /> : null}</span>)}
      <span className="chip more" data-more>+99<span className="chip-dot" /></span>
    </div>
  </div>;
}
