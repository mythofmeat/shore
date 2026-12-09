import { useLayoutEffect, useState } from "react";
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
  if (room <= 0 || ends.every((end) => end <= room)) return all;
  const fits = ends.filter((end) => end + CHIP_GAP + more <= room).length;
  const shown = all.slice(0, Math.max(fits, 1));
  if (chosen < shown.length) return shown;
  return [...shown.slice(0, Math.max(shown.length - 1, 1)), chosen];
}

function ChipFace({ chip, dot }: { chip: ChipView; dot: boolean }) {
  return <>
    {chip.filter === ON_HOLD ? <Icon name="pause" size={12} /> : null}
    <span className="chip-label">{chip.label}</span>
    {dot ? <span className="chip-dot" aria-hidden="true" /> : null}
  </>;
}

function Chip({ chip, chosen, ready, choose }: { chip: ChipView; chosen: boolean; ready: boolean; choose: () => void }) {
  const menu = useRowMenu();
  const tag = chip.filter !== null && chip.filter !== ON_HOLD ? chip.filter : undefined;
  const dot = chip.unread && !chosen;
  return <>
    <button type="button" className={`chip ${chosen ? "on" : ""}`} aria-pressed={chosen} onClick={() => { if (!menu.swallowClick()) choose(); }} {...(tag === undefined ? {} : menu.handlers)}>
      <ChipFace chip={chip} dot={dot} />
      {dot ? <span className="sr-only">(unread)</span> : null}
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
  const [ruler, setRuler] = useState<HTMLDivElement | null>(null);
  const chosenAt = chips.findIndex((chip) => chip.filter === chosen);
  const key = chips.map((chip) => chip.label).join("\u0000");
  const [measured, setMeasured] = useState<{ key: string; shown: readonly number[] }>({ key: "", shown: [] });
  useLayoutEffect(() => {
    if (ruler === null) return;
    const measure = () => {
      const widths = [...ruler.querySelectorAll<HTMLElement>("[data-chip]")].map((each) => each.offsetWidth);
      const more = [...ruler.querySelectorAll<HTMLElement>("[data-more]")].reduce((total, each) => total + each.offsetWidth, 0);
      setMeasured({ key, shown: chipsShown(widths, ruler.clientWidth, more, chosenAt) });
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(ruler);
    return () => observer.disconnect();
  }, [ruler, key, chosenAt]);
  const all = chips.map((_, at) => at);
  const fitted = measured.key === key ? measured.shown : all;
  const visible = expanded ? all : fitted;
  const hidden = chips.filter((_, at) => !visible.includes(at));
  return <div className="chips-wrap">
    <div className={`chips ${expanded ? "expanded" : ""}`} role="group" aria-label="Show threads">
      {chips.map((chip, at) => visible.includes(at) ? <Chip key={chip.label} chip={chip} chosen={chip.filter === chosen} ready={ready} choose={() => choose(chip.filter === chosen ? null : chip.filter)} /> : null)}
      {hidden.length > 0 ? <button type="button" className="chip more" aria-expanded={false} onClick={toggle} title={hidden.map((chip) => chip.label).join(", ")}>
        {`+${String(hidden.length)}`}{hidden.some((chip) => chip.unread) ? <><span className="chip-dot" aria-hidden="true" /><span className="sr-only">(unread)</span></> : null}
        <span className="sr-only">{hidden.length === 1 ? " more tag" : " more tags"}</span>
      </button> : null}
      {expanded && fitted.length < chips.length ? <button type="button" className="chip more" aria-expanded onClick={toggle}>Fewer</button> : null}
    </div>
    <div className="chips ruler" ref={setRuler} aria-hidden="true" inert>
      {chips.map((chip) => <span key={chip.label} className="chip" data-chip><ChipFace chip={chip} dot={chip.unread} /></span>)}
      <span className="chip more" data-more>+99<span className="chip-dot" /></span>
    </div>
  </div>;
}
