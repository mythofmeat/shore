import { useState } from "react";
import type { ChromeSnapshot } from "../workspace.ts";
import { Dialog, IconButton } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import { useMediaQuery } from "../ui/hooks.ts";
import { navigate, SETTINGS_PAGES, type SettingsPage } from "../app/route.ts";
import { errorText, workspace } from "../app/state.ts";
import { toasts } from "../ui/toast.tsx";
import { Form, useSubmit } from "../chat/dialogs.tsx";
import { ConnectionBanner, HaltBanner } from "../app/banner.tsx";
import { SETTINGS_PAGE_VIEWS } from "./pages.tsx";

const GROUPS = ["Chat", "Daemon", "Advanced"] as const;

export const GLOSSARY: readonly (readonly [string, string])[] = [
  ["Compact, segment", "Compacting moves a thread’s older turns out of the model’s context into a segment. You can still open a segment, and the character can still search it."],
  ["Wake", "A turn the character takes on its own, without a message from you. Its triggers decide when."],
  ["Dormant", "Not waking on its own. After a run of wakes without you, a character goes dormant until you write again."],
  ["Prompt files", "Files, and the output of commands, kept in a thread’s prompt."],
  ["Subagent", "A separate model the character can hand a task to."],
];

function Glossary() {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="settings-nav-item" onClick={() => setOpen(true)}>What the words mean</button>
    {open ? <Dialog title="What the words mean" close={() => setOpen(false)}>
      <dl className="kv">{GLOSSARY.map(([word, meaning]) => <div key={word} className="kv-row"><dt>{word}</dt><dd>{meaning}</dd></div>)}</dl>
    </Dialog> : null}
  </>;
}

function SignOut() {
  const [asking, setAsking] = useState(false);
  const close = () => setAsking(false);
  const { busy, error, run } = useSubmit(close);
  return <>
    <button type="button" className="settings-nav-item" onClick={() => setAsking(true)}>Sign out</button>
    {asking ? <Form title="Sign out of this browser?" close={close} action="Sign out" danger busy={busy} error={error} submit={() => run(async () => { await workspace.connection.signOut(); return undefined; })}>
      <p className="form-text">To sign back in you'll need a sign-in code from a device that is still signed in (Settings › Devices), or <code>shore devices link</code> on the daemon's machine.</p>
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
  return <button type="button" className={halted ? "settings-nav-item halt halted" : "settings-nav-item halt"} disabled={state.status !== "ready" || busy}
    title={halted ? "Let Shore call models and start wakes and trigger checks again" : "Cut off every model call now, and start no reply, wake or trigger check until you resume"} onClick={toggle}>
    {halted ? "Resume" : "Stop everything"}
  </button>;
}

export function Settings({ state, page, sidebarOpen, toggleSidebar }: { state: ChromeSnapshot; page: SettingsPage; sidebarOpen: boolean; toggleSidebar: () => void }) {
  const narrow = useMediaQuery("(max-width: 700px)");
  const View = SETTINGS_PAGE_VIEWS[page];
  const label = SETTINGS_PAGES.find((item) => item.id === page)?.label ?? "Settings";
  const nav = <nav className="settings-nav" aria-label="Settings">
    <button type="button" className="settings-nav-item back" onClick={() => navigate({ view: "chat" })}><Icon name="back" size={16} />Back to chat</button>
    <Glossary />
    {GROUPS.map((group) => <div key={group} className="settings-nav-group" role="group" aria-label={group}>
      <div className="settings-nav-heading">{group}</div>
      {SETTINGS_PAGES.filter((item) => item.group === group).map((item) =>
        <button key={item.id} type="button" className={`settings-nav-item ${item.id === page ? "on" : ""}`} aria-current={item.id === page ? "page" : undefined} onClick={() => navigate({ view: "settings", page: item.id })}>{item.label}</button>)}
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
      {narrow ? <details className="settings-nav-mobile"><summary>{label}<Icon name="chevronDown" size={14} /></summary>{nav}</details> : nav}
      <main className="settings-content" aria-label={label}>
        <div className="settings-page">
          <h1>{label}</h1>
          <View state={state} />
        </div>
      </main>
    </div>
  </div>;
}
