import { useCallback, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { chordText, writesText } from "../app/shortcuts.ts";
import { rememberFocus } from "./focus.ts";
import { useCloseRequest } from "./hooks.ts";
import { Icon, type IconName } from "./icons.tsx";
import { withKeys } from "./keys.tsx";

export function IconButton({ icon, label, size = 18, className = "", keys, ...props }: { icon: IconName; label: string; size?: number; keys?: string | undefined } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "aria-label">) {
  return <button type="button" className={`icon-button ${className}`} aria-label={label} title={withKeys(label, keys)} {...props}><Icon name={icon} size={size} /></button>;
}

export type MenuItem = { label: string; icon?: IconName; lead?: ReactNode; onSelect: () => void; danger?: boolean; disabled?: boolean; detail?: string; description?: string; current?: boolean; checked?: boolean; keys?: string | undefined } | "separator";

function MenuButton({ item, choose }: { item: Exclude<MenuItem, "separator">; choose: () => void }) {
  const id = useId();
  const described = item.description === undefined ? {} : { "aria-labelledby": `${id}-label`, "aria-describedby": `${id}-description` };
  return <button type="button" role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"} aria-checked={item.checked} className={item.danger === true ? "danger" : ""} disabled={item.disabled} aria-current={item.current === true ? "true" : undefined} {...described} onClick={choose}>
    {item.checked === undefined ? null : <span className="menu-check">{item.checked ? <Icon name="check" size={12} /> : null}</span>}
    {item.lead ?? (item.icon === undefined ? null : <Icon name={item.icon} size={16} />)}
    {item.description === undefined ? <span className="menu-label">{item.label}</span> : <span className="menu-text"><span className="menu-label" id={`${id}-label`}>{item.label}</span><span className="menu-description" id={`${id}-description`}>{item.description}</span></span>}
    {item.detail === undefined ? null : <span className="menu-detail">{item.detail}</span>}
    {item.keys === undefined ? null : <span className="menu-keys" data-keys={chordText(item.keys)} aria-hidden="true" />}
  </button>;
}

function focusFirst(list: HTMLElement | null): void {
  (list?.querySelector<HTMLElement>("button[aria-current=true]:not(:disabled)") ?? list?.querySelector<HTMLElement>("button:not(:disabled)"))?.focus();
}

function menuKeys(event: KeyboardEvent<HTMLElement>, list: HTMLElement | null, close: () => void): void {
  if (list === null) return;
  if (event.key === "Escape" || event.key === "Tab") { event.preventDefault(); event.stopPropagation(); close(); }
  const buttons = [...list.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  const at = buttons.findIndex((button) => button === document.activeElement);
  const letter = writesText(event) ? event.key.toLowerCase() : undefined;
  const next = event.key === "ArrowDown" ? buttons[(at + 1) % buttons.length]
    : event.key === "ArrowUp" ? buttons.at((at - 1) % buttons.length)
    : event.key === "Home" ? buttons[0]
    : event.key === "End" ? buttons.at(-1)
    : letter === undefined ? undefined
    : [...buttons.slice(at + 1), ...buttons].find((button) => button.querySelector(".menu-label")?.textContent.toLowerCase().startsWith(letter) === true);
  if (next === undefined) return;
  event.preventDefault();
  next.focus();
}

export function Menu({ label, items, trigger, triggerLabel, triggerClassName = "icon-button", align = "end", placement = "below", openEvent, defaultOpen = false, icon = "more", keys }: {
  label: string; items: readonly MenuItem[]; trigger?: ReactNode; triggerLabel?: string; triggerClassName?: string; align?: "start" | "center" | "end"; placement?: "below" | "above"; openEvent?: string; defaultOpen?: boolean; icon?: IconName; keys?: string | undefined;
}) {
  const name = triggerLabel ?? (trigger === undefined ? label : undefined);
  const [open, setOpen] = useState(defaultOpen);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (openEvent === undefined) return;
    const show = () => setOpen(true);
    addEventListener(openEvent, show);
    return () => removeEventListener(openEvent, show);
  }, [openEvent]);
  useEffect(() => {
    if (!open) return;
    const back = rememberFocus(root.current?.querySelector("button"));
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    focusFirst(list.current);
    return () => {
      document.removeEventListener("pointerdown", outside);
      back();
    };
  }, [open]);
  useCloseRequest(open, () => setOpen(false));
  return <div className="menu" ref={root} onKeyDown={(event) => { menuKeys(event, list.current, () => setOpen(false)); }}>
    <button type="button" className={triggerClassName} aria-label={name} title={name === undefined ? undefined : withKeys(name, keys)} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
      {trigger ?? <Icon name={icon} />}
    </button>
    {open ? <div className={`menu-list align-${align} ${placement}`} role="menu" id={id} aria-label={label} ref={list}>
      {items.map((item, index) => item === "separator" ? <div key={index} className="menu-separator" role="separator" /> :
        <MenuButton key={index} item={item} choose={() => { setOpen(false); item.onSelect(); }} />)}
    </div> : null}
  </div>;
}

export function PointMenu({ label, items, at, close }: { label: string; items: readonly MenuItem[]; at: { x: number; y: number }; close: () => void }) {
  const list = useRef<HTMLDivElement | null>(null);
  const [place, setPlace] = useState(at);
  const closing = useRef(close);
  closing.current = close;
  const placed = useCallback((node: HTMLDivElement | null) => {
    list.current = node;
    if (node === null) return;
    const box = node.getBoundingClientRect();
    setPlace({ x: Math.max(8, Math.min(at.x, innerWidth - box.width - 8)), y: Math.max(8, Math.min(at.y, innerHeight - box.height - 8)) });
  }, [at.x, at.y]);
  useEffect(() => {
    const back = rememberFocus();
    const outside = (event: PointerEvent) => { if (!list.current?.contains(event.target as Node)) closing.current(); };
    const dismissed = () => { closing.current(); };
    document.addEventListener("pointerdown", outside);
    addEventListener("blur", dismissed);
    addEventListener("resize", dismissed);
    focusFirst(list.current);
    return () => {
      document.removeEventListener("pointerdown", outside);
      removeEventListener("blur", dismissed);
      removeEventListener("resize", dismissed);
      back();
    };
  }, []);
  useCloseRequest(true, close);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    event.stopPropagation();
    menuKeys(event, list.current, close);
  };
  return createPortal(<div className="menu-list point" role="menu" aria-label={label} ref={placed} style={{ left: place.x, top: place.y }} onKeyDown={onKeyDown} onContextMenu={(event) => event.preventDefault()}>
    {items.map((item, index) => item === "separator" ? <div key={index} className="menu-separator" role="separator" /> :
      <MenuButton key={index} item={item} choose={() => { close(); item.onSelect(); }} />)}
  </div>, document.body);
}

function isSearchBox(target: EventTarget): boolean {
  return target instanceof HTMLInputElement && target.type === "search";
}

const DIALOG_CLOSED_EVENT = "shore:dialog-closed";

export function whenNoDialogOpen(work: () => void): () => void {
  const attempt = () => {
    if (document.querySelector("dialog[open]") !== null) return;
    removeEventListener(DIALOG_CLOSED_EVENT, attempt);
    work();
  };
  addEventListener(DIALOG_CLOSED_EVENT, attempt);
  attempt();
  return () => removeEventListener(DIALOG_CLOSED_EVENT, attempt);
}

export function Dialog({ title, close, children, footer, wide = false, describedBy }: { title: string; close: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean; describedBy?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const back = useRef<() => void>(undefined);
  const titleId = useId();
  const pressedOutside = useRef(false);
  const typed = useRef(false);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null || dialog.open) return;
    back.current = rememberFocus();
    dialog.showModal();
    (dialog.querySelector<HTMLElement>("[data-autofocus]") ?? dialog.querySelector<HTMLElement>("button[type=submit]:not(:disabled), .form-actions .button.primary:not(:disabled)") ?? dialog.querySelector<HTMLElement>(".dialog-body"))?.focus();
  }, []);
  useEffect(() => () => {
    back.current?.();
    dispatchEvent(new Event(DIALOG_CLOSED_EVENT));
  }, []);
  return <dialog ref={ref} tabIndex={-1} className={`dialog ${wide ? "wide" : ""}`} aria-labelledby={titleId} aria-describedby={describedBy} onCancel={(event) => { event.preventDefault(); close(); }}
    onPointerDown={(event) => { pressedOutside.current = event.target === event.currentTarget; }}
    onInput={(event) => { if (!isSearchBox(event.target)) typed.current = true; }}
    onClick={(event) => { if (event.target === event.currentTarget && pressedOutside.current && !typed.current) close(); }}
    onKeyDown={(event) => { if (event.key === "Escape" && isSearchBox(event.target)) { event.preventDefault(); close(); } }}>
    <div className="dialog-body" tabIndex={-1}>
      <header className="dialog-header"><h2 id={titleId}>{title}</h2><IconButton icon="close" label="Close" onClick={close} /></header>
      {children}
      {footer === undefined ? null : <footer className="dialog-footer">{footer}</footer>}
    </div>
  </dialog>;
}

export function Switch({ checked, change, label, disabled = false }: { checked: boolean; change: (value: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" className="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => change(!checked)}><span /></button>;
}

export function Spinner({ label = "Loading" }: { label?: string }) {
  return <span className="spinner" role="status" aria-label={label} />;
}
