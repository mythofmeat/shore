import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { required } from "../../util/required.ts";

export const SIDEBAR_WIDTH_KEY = "shore.sidebar-width";
export const NARROWEST = 240;
export const WIDEST = 480;
const STEP = 16;
const ROOM_FOR_MAIN = 560;

export function clampWidth(width: number): number {
  return Math.round(Math.min(WIDEST, Math.max(NARROWEST, width)));
}

export function chosenWidth(stored: string): number | undefined {
  const width = Number(stored);
  return stored.trim() === "" || !Number.isFinite(width) ? undefined : clampWidth(width);
}

export function widthValue(width: number): string {
  return `min(${String(width)}px, max(${String(NARROWEST)}px, 100vw - ${String(ROOM_FOR_MAIN)}px))`;
}

export function widthStyle(width: number | undefined): CSSProperties | undefined {
  return width === undefined ? undefined : { "--sidebar-width": widthValue(width) } as CSSProperties;
}

function stepped(key: string, from: number): number | undefined {
  switch (key) {
    case "ArrowLeft": return from - STEP;
    case "ArrowRight": return from + STEP;
    case "Home": return NARROWEST;
    case "End": return WIDEST;
    default: return undefined;
  }
}

export function SidebarResizer({ chosen, choose }: { chosen: number | undefined; choose: (width: number | undefined) => void }) {
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; from: number; to: number | undefined } | null>(null);
  const [shown, setShown] = useState<number | undefined>(undefined);
  const sidebar = () => required(handle.current?.parentElement);
  const measured = () => Math.round(sidebar().getBoundingClientRect().width);
  useEffect(() => {
    const watcher = new ResizeObserver(() => { setShown(measured()); });
    watcher.observe(sidebar());
    return () => { watcher.disconnect(); };
  }, []);
  const shell = () => handle.current?.closest<HTMLElement>(".shell");
  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const from = chosen ?? measured();
    drag.current = { x: event.clientX, from, to: undefined };
    shell()?.setAttribute("data-resizing", "");
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const at = drag.current;
    if (at === null) return;
    at.to = clampWidth(at.from + event.clientX - at.x);
    shell()?.style.setProperty("--sidebar-width", widthValue(at.to));
  };
  const end = () => {
    const at = drag.current;
    if (at === null) return;
    drag.current = null;
    shell()?.removeAttribute("data-resizing");
    if (at.to !== undefined) choose(at.to);
  };
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = stepped(event.key, chosen ?? measured());
    if (next === undefined) return;
    event.preventDefault();
    choose(clampWidth(next));
  };
  const now = chosen ?? shown;
  return <div ref={handle} role="separator" tabIndex={0} className="sidebar-resizer" aria-orientation="vertical" aria-label="Sidebar width"
    aria-valuemin={NARROWEST} aria-valuemax={WIDEST} aria-valuenow={now} aria-valuetext={now === undefined ? undefined : `${chosen === undefined ? "Auto, " : ""}${String(now)} pixels`}
    title="Drag to resize sidebar. Double-click to reset to automatic width."
    onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onDoubleClick={() => { choose(undefined); }} onKeyDown={key} />;
}
