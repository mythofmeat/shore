import { useState, type ReactNode } from "react";
import type { ChromeSnapshot } from "../workspace.ts";
import { workspace } from "../app/state.ts";
import { SettingRow, SettingsSection } from "./layout.tsx";
import { NeedsCharacter, useAction } from "./shared.tsx";
import { Tree } from "./tree.tsx";

export function DebugPage({ state }: { state: ChromeSnapshot }) {
  const { busy, run } = useAction();
  const [result, setResult] = useState<{ title: string; value: unknown }>();
  if (state.character === null) return <NeedsCharacter />;
  const action = <T,>(title: string, work: () => Promise<T>, done: (value: T) => string) => <button type="button" className="button" disabled={busy} onClick={() => void run(async () => {
    const value = await work(); setResult({ title, value }); return done(value);
  })}>{title}</button>;
  const rows: [string, string, ReactNode][] = [
    ["Send cache keepalive", "Send a keepalive ping to the provider immediately to keep the prompt cache warm.",
      action("Ping", () => workspace.actions.run("keepalive_ping_now", {}), (value) => `Keepalive ${value.status}`)],
    ["Start cache keepalive", "Activate the character’s prompt cache keepalive loop without sending a message.",
      action("Start", () => workspace.actions.run("session_activate", {}), () => "Keepalive started")],
  ];
  return <>
    <p className="settings-description">Prompt cache controls for {state.character}. Actions run immediately.</p>
    <SettingsSection title="Controls">
      <div className="rows">{rows.map(([label, description, control]) => <SettingRow key={label} label={label} description={description}>{control}</SettingRow>)}</div>
    </SettingsSection>
    {result === undefined ? null : <SettingsSection title={`Last result: ${result.title}`}><div className="rows padded"><Tree value={result.value} /></div></SettingsSection>}
  </>;
}
