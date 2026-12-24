import { useCallback, useEffect, useState } from "react";
import type { WebDevice, WebDeviceList, WebLoginCode, WebNewDevice } from "../../protocol/web.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { copyText } from "../clipboard.ts";
import { deviceOrigin, loginLink, loopbackOrigin } from "../login_link.ts";
import { useStoredText } from "../ui/hooks.ts";
import { QrCode } from "../ui/qr.tsx";
import { workspace } from "../app/state.ts";
import { Form } from "../chat/dialogs.tsx";
import { SettingRow, SettingsSection } from "./layout.tsx";
import { useAction } from "./shared.tsx";

const ADDRESS_KEY = "shore.device-address";
const ADDRESS_HINT = "Enter an address such as my-computer:7340 or https://my-computer.example.";
const KINDS: Record<WebDevice["kind"], string> = { browser: "Browser", cli: "CLI", automation: "Automation key" };

export function countdown(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, "0")}`;
}

export function lastUsed(at: number | undefined, now: number): string {
  if (at === undefined || at === 0) return "never used";
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "used just now";
  if (minutes < 60) return `used ${String(minutes)} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `used ${String(hours)} h ago`;
  return `used ${new Date(at).toLocaleDateString()}`;
}

export function deviceDetail(device: WebDevice, now: number): string {
  const kind = device.operations === undefined ? KINDS[device.kind] : `${KINDS[device.kind]} for ${device.operations.join(", ")}`;
  return `${kind} · ${lastUsed(device.last_used_at, now)}`;
}

function SignInCode() {
  const [address, setAddress] = useStoredText(ADDRESS_KEY, () => loopbackOrigin(location.origin) ? "" : location.origin);
  const [code, setCode] = useState<WebLoginCode>();
  const [now, setNow] = useState(() => Date.now());
  const { busy, run } = useAction();
  useEffect(() => {
    if (code === undefined) return;
    const timer = setInterval(() => { setNow(Date.now()); }, 1000);
    return () => { clearInterval(timer); };
  }, [code]);
  const origin = deviceOrigin(address);
  const live = code !== undefined && code.expires_at > now ? code : undefined;
  const shown = origin === undefined || live === undefined ? undefined : { link: loginLink(origin, live.code), left: live.expires_at - now };
  const show = () => void run(async () => { const created = await workspace.connection.loginCode(); setNow(Date.now()); setCode(created); return undefined; });
  return <SettingsSection title="Sign in another browser" description="Scan the QR code or open the link on another device to sign in without entering your password. Each link is single-use and expires after 5 minutes.">
    <div className="rows padded">
      <label className="field">
        <span>Server address for other device</span>
        <input className="input mono" value={address} placeholder="my-computer:7340" spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(event) => setAddress(event.target.value)} />
      </label>
      {address.trim() === "" ? <p className="setting-description">Enter a LAN, Tailscale, or domain address reachable from the other device to generate a sign-in code.</p> : null}
      {address.trim() !== "" && origin === undefined ? <p className="form-error" role="alert">{ADDRESS_HINT}</p> : null}
      {origin !== undefined && loopbackOrigin(origin) ? <p className="setting-description">{origin} is only reachable on this machine. Enter a network or tailnet address the other device can reach.</p> : null}
      <div className="actions-row tight"><button type="button" className="button primary" disabled={busy || origin === undefined} onClick={show}>{code === undefined ? "Generate sign-in code" : "Generate new code"}</button></div>
      {shown !== undefined ? <div className="login-code">
        <QrCode text={shown.link} label="Sign-in code" />
        <div className="login-code-text">
          <p className="setting-description">Scan with the other device’s camera, or open the link directly.</p>
          <code className="login-code-link">{shown.link}</code>
          <div className="actions-row tight"><button type="button" className="button" onClick={() => void run(async () => { await copyText(shown.link); return "Link copied"; })}>Copy link</button></div>
          <p className="setting-description">Expires in {countdown(shown.left)}</p>
        </div>
      </div> : code !== undefined && live === undefined ? <p className="setting-description">Sign-in code expired. Generate a new one.</p> : null}
    </div>
  </SettingsSection>;
}

function PasswordSection() {
  const [set, setSet] = useState<boolean>();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const { busy, run } = useAction();
  useEffect(() => {
    workspace.connection.signInState().then((state) => { setSet(state.password_set); }, () => {});
  }, []);
  const save = () => void run(async () => {
    if (set === true) await workspace.connection.changePassword(current, next);
    else await workspace.connection.choosePassword(next);
    setCurrent(""); setNext(""); setAgain(""); setSet(true);
    return set === true ? "Password changed" : "Password set";
  });
  return <SettingsSection title="Password" description={set === false
    ? "No password is set on this daemon yet. Set one to allow browsers and CLI clients to sign in."
    : "Used by all browsers and CLI clients to sign in. Existing sessions remain active after a password change; revoke any untrusted devices below."}>
    <div className="rows padded">
      {set === true ? <label className="field">
        <span>Current password</span>
        <input className="input" type="password" autoComplete="current-password" value={current} onChange={(event) => setCurrent(event.target.value)} />
      </label> : null}
      <label className="field">
        <span>New password</span>
        <input className="input" type="password" autoComplete="new-password" value={next} onChange={(event) => setNext(event.target.value)} />
      </label>
      <label className="field">
        <span>Confirm password</span>
        <input className="input" type="password" autoComplete="new-password" value={again} onChange={(event) => setAgain(event.target.value)} />
      </label>
      {again !== "" && again !== next ? <p className="form-error" role="alert">Passwords do not match.</p> : null}
      <div className="actions-row tight"><button type="button" className="button primary" disabled={busy || set === undefined || next === "" || again !== next || (set && current === "")} onClick={save}>{set === true ? "Change password" : "Set password"}</button></div>
    </div>
  </SettingsSection>;
}

function NewKey({ state, made }: { state: ChromeSnapshot; made: () => void }) {
  const [name, setName] = useState("");
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [key, setKey] = useState<WebNewDevice>();
  const { busy, run } = useAction();
  const offered = [...state.requests, ...state.operations].filter((operation) => !["switch_character", "switch_thread"].includes(operation.name));
  const groups = [...new Set(offered.map((operation) => operation.category))].map((category) => [category, offered.filter((operation) => operation.category === category)] as const);
  const toggle = (operation: string, on: boolean) => { setChosen((current) => on ? [...current, operation] : current.filter((item) => item !== operation)); };
  const create = () => void run(async () => {
    setKey(await workspace.connection.automationKey(name, chosen));
    setName(""); setChosen([]); made();
    return undefined;
  });
  return <SettingsSection title="New automation key" description="Create a scoped bearer token for scripts, shortcuts, or Home Assistant. The key is shown only once.">
    <div className="rows padded">
      <label className="field">
        <span>Name</span>
        <input className="input" value={name} placeholder="Phone shortcuts" onChange={(event) => setName(event.target.value)} />
      </label>
      <fieldset className="field key-operations">
        <legend>Allowed operations</legend>
        {groups.map(([category, operations]) => <div key={category} className="key-operation-group" role="group" aria-label={category}>
          <div className="key-operation-heading">{category}</div>
          {operations.map((operation) => <label key={operation.name} className="check">
            <input type="checkbox" checked={chosen.includes(operation.name)} onChange={(event) => toggle(operation.name, event.target.checked)} />
            {operation.label}
          </label>)}
        </div>)}
      </fieldset>
      <div className="actions-row tight"><button type="button" className="button primary" disabled={busy || name.trim() === "" || chosen.length === 0} onClick={create}>Create key</button></div>
      {key === undefined ? null : <div className="new-key" role="status">
        <p className="setting-description">Copy the key for {key.device.name} now; it will not be shown again. Pass it in an <code>Authorization: Bearer</code> header, for example:</p>
        <pre className="key-example">{`curl -X POST ${location.origin}/api/op/${key.device.operations?.[0] ?? "status"} \\\n  -H "Authorization: Bearer ${key.token}" \\\n  -H "Content-Type: application/json" -d '{}'`}</pre>
        <div className="actions-row tight"><button type="button" className="button" onClick={() => void run(async () => { await copyText(key.token); return "Key copied"; })}>Copy key</button>
          <button type="button" className="button" onClick={() => setKey(undefined)}>Done</button></div>
      </div>}
    </div>
  </SettingsSection>;
}

export function DevicesPage({ state }: { state: ChromeSnapshot }) {
  const [list, setList] = useState<WebDeviceList>();
  const [confirmSelf, setConfirmSelf] = useState<WebDevice | null>(null);
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const { busy, run } = useAction();
  const refresh = useCallback(() => {
    workspace.connection.devices().then((devices) => { setList(devices); setNow(Date.now()); setError(""); }, (failure: unknown) => { setError(failure instanceof Error ? failure.message : String(failure)); });
  }, []);
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 5_000);
    return () => { clearInterval(timer); };
  }, [refresh]);
  const revoke = (device: WebDevice) => void run(async () => {
    await workspace.connection.revokeDevice(device.id);
    setConfirmSelf(null);
    refresh();
    return `Signed out ${device.name}`;
  });
  return <>
    <p className="settings-description">All browsers, desktop apps, CLI sessions, and automation keys with access to Shore. Revoke access for any device here.</p>
    <PasswordSection />
    <SettingsSection title="Signed in" description={<>To sign in from the CLI, run <code>shore sign-in {location.origin}</code> and enter the password.</>}>
      {error !== "" ? <p className="form-error" role="alert">{error}</p> : null}
      <div className="rows">{(list?.devices ?? []).map((device) => <SettingRow key={device.id} label={<>{device.name}{device.current ? <span className="device-current"> · current</span> : null}</>} description={deviceDetail(device, now)}>
        <button type="button" className="button" disabled={busy} onClick={() => device.current ? setConfirmSelf(device) : revoke(device)}>Sign out</button>
      </SettingRow>)}</div>
    </SettingsSection>
    {confirmSelf === null ? null : <Form title="Sign out this device?" close={() => setConfirmSelf(null)} action="Sign out" danger busy={busy} error="" submit={() => revoke(confirmSelf)}>
      <p className="form-text">This is your current session. You will need your password or a sign-in link to sign back in.</p>
    </Form>}
    <SignInCode />
    <NewKey state={state} made={refresh} />
  </>;
}
