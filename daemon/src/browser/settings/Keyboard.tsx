import { useState, type KeyboardEvent } from "react";
import type { ChromeSnapshot } from "../workspace.ts";
import { ACTIONS, assign, chordOf, chordParts, chordText, DEFAULT_BINDINGS, keyLabel, refusal, shortcutRows, storedBindings, type Bindings, type ShortcutAction, type ShortcutRow } from "../app/shortcuts.ts";
import { useKeyBindings } from "../app/key_bindings.ts";
import { ENTER_SENDS_KEY, VIM_MODE_KEY } from "../app/state.ts";
import { Switch } from "../ui/controls.tsx";
import { useStoredFlag } from "../ui/hooks.ts";
import { toasts } from "../ui/toast.tsx";
import { SettingRow, SettingsSection } from "./layout.tsx";

function Keys({ keys }: { keys: readonly string[] }) {
  if (keys.length === 0) return <span className="setting-description">Unassigned</span>;
  return <>{keys.map((chord) => <span key={chord} className="chord" aria-label={chordText(chord)}>{chordParts(chord).map((part, index) => <kbd key={index}>{part}</kbd>)}</span>)}</>;
}

function FixedLine({ row }: { row: ShortcutRow }) {
  return <div className="setting-row shortcut-row">
    <div className="setting-text"><div className="setting-label">{row.description}</div><div className="setting-description">{row.fixed}</div></div>
    <div className="setting-control keys"><Keys keys={row.keys} /></div>
  </div>;
}

function ShortcutLine({ row, action, bindings, change }: { row: ShortcutRow; action: ShortcutAction; bindings: Bindings; change: (next: Bindings) => void }) {
  const [recording, setRecording] = useState(false);
  const [problem, setProblem] = useState("");
  const set = (keys: readonly string[]) => {
    const { bindings: next, from } = assign(bindings, action.id, keys);
    change(next);
    setRecording(false);
    setProblem("");
    const losers = ACTIONS.filter((item) => from.includes(item.id)).map((item) => `“${item.description}”`);
    if (losers.length > 0) toasts.show(`Reassigned ${keys.map((chord) => chordText(chord)).join(", ")} from ${losers.join(" and ")}`);
  };
  const record = (event: KeyboardEvent<HTMLInputElement>) => {
    const chord = chordOf(event);
    if (chord === undefined) return;
    event.preventDefault();
    const refused = refusal(action.where, chord);
    if (refused === undefined) set([chord]);
    else setProblem(refused);
  };
  const changed = bindings[action.id].join("\n") !== action.keys.join("\n");
  return <div className="setting-row shortcut-row">
    <div className="setting-text">
      <div className="setting-label">{row.description}</div>
      {problem === "" ? null : <div className="form-error" role="alert">{problem}</div>}
    </div>
    <div className="setting-control keys">
      {recording ? <>
        <input className="input key-recorder" readOnly autoFocus aria-label={`New shortcut for ${row.description}`} placeholder="Press keys" onKeyDown={record} />
        <button type="button" className="button ghost" onClick={() => set([])}>Clear</button>
        <button type="button" className="button ghost" onClick={() => { setRecording(false); setProblem(""); }}>Cancel</button>
      </> : <>
        <Keys keys={row.keys} />
        <button type="button" className="button ghost" aria-label={`Change shortcut for ${row.description}`} onClick={() => setRecording(true)}>Change</button>
        {changed ? <button type="button" className="button ghost" aria-label={`Reset shortcut for ${row.description} to ${action.keys.map((chord) => chordText(chord)).join(", ")}`} onClick={() => set(action.keys)}>Reset</button> : null}
      </>}
    </div>
  </div>;
}

export function KeyboardPage(_: { state: ChromeSnapshot }) {
  const groups = ["Anywhere", "Message box", "Thread"] as const;
  const [enterSends, setEnterSends] = useStoredFlag(ENTER_SENDS_KEY, true);
  const [vim, setVim] = useStoredFlag(VIM_MODE_KEY, false);
  const [bindings, change] = useKeyBindings();
  const rows = shortcutRows(bindings, enterSends, vim);
  return <>
    <p className="settings-description">Shortcuts are active throughout the chat interface and sync across browsers via the daemon.</p>
    <SettingsSection title="Composer">
      <div className="rows">
        <SettingRow label="Enter sends" description={`When disabled, Enter inserts a newline and ${keyLabel("Mod")}+Enter sends. On mobile, Enter always inserts a newline.`}>
          <Switch label="Enter sends" checked={enterSends} change={setEnterSends} />
        </SettingRow>
        <SettingRow label="Vim mode" description="Edit messages with Vim keybindings. Starts in insert mode; press Esc for normal mode. Disabled on mobile.">
          <Switch label="Vim mode" checked={vim} change={setVim} />
        </SettingRow>
      </div>
    </SettingsSection>
    {groups.map((group) => <SettingsSection key={group} title={group} actions={group === "Anywhere" && storedBindings(bindings) !== "" ? <button type="button" className="button" onClick={() => { change(DEFAULT_BINDINGS); toasts.show("All shortcuts reset to defaults"); }}>Reset all</button> : undefined}>
      <div className="rows">
        {rows.filter((row) => row.where === group).map((row) => {
          const action = ACTIONS.find((item) => item.id === row.id);
          return action === undefined ? <FixedLine key={row.description} row={row} /> : <ShortcutLine key={action.id} row={row} action={action} bindings={bindings} change={change} />;
        })}
      </div>
    </SettingsSection>)}
  </>;
}
