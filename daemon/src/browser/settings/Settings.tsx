import { useRef, useState, type KeyboardEvent } from "react";
import type { ChromeSnapshot } from "../workspace.ts";
import { IconButton } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import { useMediaQuery } from "../ui/hooks.ts";
import { navigate, SETTINGS_PAGES, type SettingsPage } from "../app/route.ts";
import { errorText, workspace } from "../app/state.ts";
import { isDesktopApp } from "../platform.ts";
import { rowKeys } from "../ui/rows.ts";
import { toasts } from "../ui/toast.tsx";
import { Form, useSubmit } from "../chat/dialogs.tsx";
import { ConnectionBanner, HaltBanner } from "../app/banner.tsx";
import { SETTINGS_PAGE_VIEWS } from "./pages.tsx";

const GROUPS = ["Chat", "Account", "Advanced"] as const;

const CONTROLS = ["button", "input", "select", "textarea", "a[href]"].map((control) => `.settings-content ${control}:not(:disabled)`).join(", ");

function navKeys(event: KeyboardEvent<HTMLElement>): void {
  rowKeys(event);
  if (event.key !== "ArrowRight" || event.defaultPrevented) return;
  event.preventDefault();
  document.querySelector<HTMLElement>(CONTROLS)?.focus();
}

function SignOut() {
  const [asking, setAsking] = useState(false);
  const close = () => setAsking(false);
  const { busy, error, run } = useSubmit(close);
  const desktop = isDesktopApp();
  return <>
    <button type="button" data-row className="settings-nav-item" onClick={() => setAsking(true)}>Sign out</button>
    {asking ? <Form title={desktop ? "Sign out of Shore?" : "Sign out of this browser?"} close={close} action="Sign out" danger busy={busy} error={error} submit={() => run(async () => { await workspace.connection.signOut(); return undefined; })}>
      <p className="form-text">You can sign back in with your password, or with a one-time link from another signed-in device.</p>
    </Form> : null}
  </>;
}

function HaltToggle({ state }: { state: ChromeSnapshot }) {
  const [busy, setBusy] = useState(false);
  if (state.halt === null) return null;
  const halted = state.halt.halted;
  const toggle = () => {
    setBusy(true);
    void workspace.setHalted(!halted).catch((error: unknown) => { toasts.show(errorText(error), "error"); }).finally(() => { setBusy(false); });
  };
  return <button type="button" data-row className={halted ? "settings-nav-item halt halted" : "settings-nav-item halt"} disabled={state.status !== "ready" || busy}
    title={halted ? "Resume model calls and reminders" : "Pause all model calls and reminders until resumed"} onClick={toggle}>
    {halted ? "Resume" : "Pause Shore"}
  </button>;
}

export function Settings({ state, page, sidebarOpen, toggleSidebar }: { state: ChromeSnapshot; page: SettingsPage; sidebarOpen: boolean; toggleSidebar: () => void }) {
  const narrow = useMediaQuery("(max-width: 860px)");
  const mobileNav = useRef<HTMLDetailsElement>(null);
  const View = SETTINGS_PAGE_VIEWS[page];
  const label = SETTINGS_PAGES.find((item) => item.id === page)?.label ?? "Settings";
  const go = (next: SettingsPage) => {
    if (mobileNav.current !== null) mobileNav.current.open = false;
    navigate({ view: "settings", page: next });
  };
  const nav = <nav className="settings-nav" aria-label="Settings" data-rows onKeyDown={navKeys}>
    <button type="button" data-row className="settings-nav-item back" onClick={() => navigate({ view: "chat" })}><Icon name="back" size={16} />Back to chat</button>
    {GROUPS.map((group) => <div key={group} className="settings-nav-group" role="group" aria-label={group}>
      <div className="settings-nav-heading">{group}</div>
      {SETTINGS_PAGES.filter((item) => item.group === group).map((item) =>
        <button key={item.id} type="button" data-row className={`settings-nav-item ${item.id === page ? "on" : ""}`} aria-current={item.id === page ? "page" : undefined} onClick={() => go(item.id)}>{item.label}</button>)}
    </div>)}
    <div className="settings-nav-footer"><HaltToggle state={state} /><SignOut /></div>
  </nav>;
  return <div className="settings">
    {!sidebarOpen || narrow ? <header className="topbar settings-topbar">
      {!sidebarOpen ? <IconButton icon={narrow ? "menu" : "panel"} label={narrow ? "Open sidebar" : "Expand sidebar"} onClick={toggleSidebar} /> : null}
      <div className="topbar-title"><span className="topbar-name">Settings</span>{narrow ? <><span className="topbar-separator">/</span><span className="topbar-thread">{label}</span></> : null}</div>
    </header> : null}
    <ConnectionBanner state={state} />
    <HaltBanner state={state} />
    <div className="settings-body">
      {narrow ? <details ref={mobileNav} className="settings-nav-mobile"><summary>{label}<Icon name="chevronDown" size={14} /></summary>{nav}</details> : nav}
      <main className="settings-content" aria-label={label} tabIndex={-1}>
        <div className="settings-page">
          <h1>{label}</h1>
          <View state={state} />
        </div>
      </main>
    </div>
  </div>;
}
