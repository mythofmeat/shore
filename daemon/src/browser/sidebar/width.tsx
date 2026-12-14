import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";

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
  const measured = () => Math.round(handle.current?.parentElement?.getBoundingClientRect().width ?? 0);
  useEffect(() => {
    const sidebar = handle.current?.parentElement;
    if (sidebar === null || sidebar === undefined) return;
    const measure = () => { setShown(measured()); };
    measure();
    const watcher = new ResizeObserver(measure);
    watcher.observe(sidebar);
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
    aria-valuemin={NARROWEST} aria-valuemax={WIDEST} aria-valuenow={now} aria-valuetext={now === undefined ? undefined : `${chosen === undefined ? "Fits the window, " : ""}${String(now)} pixels`}
    title="Drag to change the sidebar's width. Double-click to let it fit the window again."
    onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onDoubleClick={() => { choose(undefined); }} onKeyDown={key} />;
}
