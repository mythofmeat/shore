import { useEffect, useId, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import { openTagDialog } from "../app/intents.ts";
import { PointMenu } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import { filtering, NO_FILTER, ON_HOLD, toggled, type FilterOption, type FilterSide, type ThreadFilter } from "./order.ts";
import { useRowMenu } from "./row_menu.ts";

const ARROW_STEPS: Readonly<Record<string, number>> = { ArrowDown: 1, ArrowUp: -1 };

export function filterLabel(key: string): string {
  return key === ON_HOLD ? "On hold" : key;
}

function UnreadDot() {
  return <><span className="filter-dot" aria-hidden="true" /><span className="sr-only">(unread)</span></>;
}

function OptionRow({ option, filter, ready, change, close }: { option: FilterOption; filter: ThreadFilter; ready: boolean; change: (next: ThreadFilter) => void; close: () => void }) {
  const menu = useRowMenu();
  const label = filterLabel(option.key);
  const shown = filter.show.includes(option.key);
  const hidden = filter.hide.includes(option.key);
  const tag = option.key === ON_HOLD ? undefined : option.key;
  const flip = (side: FilterSide) => change(toggled(filter, option.key, side));
  const manage = (kind: "rename" | "delete", name: string) => () => { close(); openTagDialog({ kind, tag: name }); };
  return <li className={`filter-option ${shown ? "shown" : ""} ${hidden ? "hidden" : ""}`}>
    <button type="button" className="filter-show" aria-pressed={shown} onClick={() => { if (!menu.swallowClick()) flip("show"); }} {...(tag === undefined ? {} : menu.handlers)}>
      <span className="filter-box" aria-hidden="true">{shown ? <Icon name="check" size={12} /> : null}</span>
      {tag === undefined ? <Icon name="pause" size={13} /> : null}
      <span className="filter-label">{label}</span>
      {option.unread ? <UnreadDot /> : null}
      <span className="filter-count" aria-hidden="true">{String(option.count)}</span>
      <span className="sr-only">{option.count === 1 ? "(1 thread)" : `(${String(option.count)} threads)`}</span>
    </button>
    <button type="button" className="filter-hide" aria-pressed={hidden} aria-label={`Hide ${label}`} title={`Hide ${label}`} onClick={() => flip("hide")}><Icon name="ban" size={14} /></button>
    {tag === undefined || menu.at === null ? null : <PointMenu label={`Options for the tag ${tag}`} at={menu.at} close={menu.close} items={[
      { label: "Rename tag…", icon: "edit", onSelect: manage("rename", tag), disabled: !ready },
      { label: "Remove from every thread…", icon: "trash", onSelect: manage("delete", tag), disabled: !ready, danger: true },
    ]} />}
  </li>;
}

export function ThreadFilterButton({ options, filter, ready, hiddenUnread, change }: {
  options: readonly FilterOption[]; filter: ThreadFilter; ready: boolean; hiddenUnread: boolean; change: (next: ThreadFilter) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const ours = (target: EventTarget | null) => target instanceof Element && (root.current?.contains(target) === true || target.closest(".menu-list.point") !== null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!ours(event.target)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    panel.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  const shut = () => { setOpen(false); root.current?.querySelector<HTMLButtonElement>(".sidebar-filter")?.focus(); };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = ARROW_STEPS[event.key];
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); shut(); }
    if (step === undefined) return;
    event.preventDefault();
    const stops = [...(panel.current?.querySelectorAll<HTMLButtonElement>(".filter-show, .filter-clear:not(:disabled)") ?? [])];
    const at = stops.findIndex((stop) => (stop.closest(".filter-option") ?? stop).contains(document.activeElement));
    stops.at(at === -1 ? Math.min(step, 0) : (at + step) % stops.length)?.focus();
  };
  const onBlur = (event: FocusEvent<HTMLDivElement>) => { if (event.relatedTarget !== null && !ours(event.relatedTarget)) setOpen(false); };
  const tags = options.filter((option) => option.key !== ON_HOLD);
  const held = options.filter((option) => option.key === ON_HOLD);
  const row = (option: FilterOption) => <OptionRow key={option.key} option={option} filter={filter} ready={ready} change={change} close={() => setOpen(false)} />;
  return <div className="filter-control" ref={root} onKeyDown={open ? onKeyDown : undefined} onBlur={open ? onBlur : undefined}>
    <button type="button" className={`sidebar-filter ${filtering(filter) ? "on" : ""}`} aria-label="Filter threads" title="Filter threads" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
      <Icon name="filter" size={16} />
      {hiddenUnread ? <><span className="unread-dot" aria-hidden="true" /><span className="sr-only">(unread in threads the filter hides)</span></> : null}
    </button>
    {open ? <div className="filter-panel" role="dialog" id={id} aria-label="Filter threads" ref={panel}>
      <div className="filter-head" aria-hidden="true"><span>Show only</span><span>Hide</span></div>
      {tags.length === 0 ? null : <ul className="filter-options" aria-label="Tags">{tags.map(row)}</ul>}
      {held.length === 0 ? null : <ul className="filter-options" aria-label="On hold">{held.map(row)}</ul>}
      <button type="button" className="filter-clear" disabled={!filtering(filter)} onClick={() => change(NO_FILTER)}>Clear filters</button>
    </div> : null}
  </div>;
}

export function ActiveFilters({ filter, change }: { filter: ThreadFilter; change: (next: ThreadFilter) => void }) {
  if (!filtering(filter)) return null;
  const pill = (key: string, side: FilterSide) => {
    const label = filterLabel(key);
    return <button key={`${side}:${key}`} type="button" className={`filter-pill ${side === "hide" ? "hiding" : ""}`} aria-label={side === "show" ? `Stop showing only ${label}` : `Stop hiding ${label}`} title={side === "show" ? `Showing only ${label}` : `Hiding ${label}`} onClick={() => change(toggled(filter, key, side))}>
      {side === "hide" ? <Icon name="ban" size={12} /> : null}
      <span className="filter-pill-label">{label}</span>
      <Icon name="close" size={12} />
    </button>;
  };
  return <div className="filter-pills" role="group" aria-label="Filters">
    {filter.show.map((key) => pill(key, "show"))}
    {filter.hide.map((key) => pill(key, "hide"))}
    <button type="button" className="filter-pills-clear" onClick={() => change(NO_FILTER)}>Clear</button>
  </div>;
}
