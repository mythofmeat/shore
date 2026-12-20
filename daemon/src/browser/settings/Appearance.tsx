import type { ChromeSnapshot } from "../workspace.ts";
import { VIEW_CONTROLS, type ViewKey } from "../preferences.ts";
import type { NotifyPermission } from "../notifications.ts";
import type { PushStatus } from "../web_push.ts";
import { FONT_SIZES } from "../font_size.ts";
import { THEMES } from "../theme.ts";
import { addressInV4, INTERFACE_KEY } from "../interface_version.ts";
import { writeStored } from "../stored.ts";
import { Switch } from "../ui/controls.tsx";
import { browserPush, display, fontSizes, notifier, perform, STREAM_KEY, themes, useDisplay, useFontSize, useNotifications, usePush, useTheme } from "../app/state.ts";
import { isDesktopApp } from "../platform.ts";
import { useStoredFlag } from "../ui/hooks.ts";
import { SettingRow, SettingsSection } from "./layout.tsx";
import { radioKeys } from "../ui/rows.ts";

const TOGGLES: readonly { key: ViewKey; description: string }[] = [
  { key: "timestamps", description: "Show the time next to each message." },
  { key: "thinking", description: "Show a collapsible Reasoning block above replies that include thinking." },
  { key: "tools", description: "Show tool calls and results as collapsible entries." },
  { key: "images", description: "Show images attached to messages and returned by tools." },
  { key: "metadata", description: "Show model, token counts, and timing below replies." },
  { key: "notes", description: "Show system notes attached to messages for the model (such as timestamps and wake context)." },
];

const NOTIFY_DESCRIPTION = "Show desktop notifications and an unread count for new replies, reminders, and errors while Shore is unfocused.";
const NOTIFY_NOTES: Partial<Record<NotifyPermission, string>> = {
  unavailable: "Desktop notifications require HTTPS or localhost.",
  denied: "Notifications are blocked in your browser or system settings.",
};
const PUSH_DESCRIPTION = "Send encrypted push notifications to this browser even when Shore is closed. Signing out disables push notifications.";
const PUSH_NOTES: Partial<Record<PushStatus, string>> = {
  unavailable: "Push notifications are unavailable here (requires HTTPS or localhost; on iOS/iPadOS, add Shore to the Home Screen).",
  blocked: "Notifications are blocked in browser settings.",
};
const NOTIFY_UNDECIDED = "Notification permission has not been granted yet. Toggle off and on again to prompt for permission.";

function openV4(): void {
  writeStored(INTERFACE_KEY, "v4");
  location.assign(addressInV4({ pathname: location.pathname, hash: "#settings/appearance" }));
}

export function AppearancePage(_: { state: ChromeSnapshot }) {
  const theme = useTheme();
  const fontSize = useFontSize();
  const values = useDisplay();
  const store = themes;
  const desktop = isDesktopApp();
  const [stream, setStream] = useStoredFlag(STREAM_KEY, true);
  const notify = useNotifications();
  const push = usePush();
  const note = notify.permission === "default" ? notify.enabled ? NOTIFY_UNDECIDED : undefined : NOTIFY_NOTES[notify.permission];
  return <>
    <p className="settings-description">Theme, text size, and thread display settings sync across your devices. Notification settings apply to {desktop ? "this app" : "this browser"}.</p>
    <SettingsSection title="Theme">
      <div className="theme-grid" role="radiogroup" aria-label="Theme" onKeyDown={radioKeys}>
        {THEMES.map((item) => <button key={item.id} type="button" role="radio" aria-checked={theme === item.id} className={`theme-card ${theme === item.id ? "on" : ""}`} onClick={() => store.select(item.id)}>
          <span className="theme-swatch" data-theme={item.id}><span className="theme-swatch-bar" /><span className="theme-swatch-line" /><span className="theme-swatch-line short" /><span className="theme-swatch-dot" /></span>
          <span className="theme-name">{item.label}</span>
          <span className="theme-description">{item.description}</span>
        </button>)}
      </div>
      {store.error === "" ? null : <p className="form-error" role="alert">{store.error}</p>}
    </SettingsSection>
    <SettingsSection title="Text size">
      <div className="segmented" role="radiogroup" aria-label="Text size" onKeyDown={radioKeys}>
        {FONT_SIZES.map((item) => <button key={item.id} type="button" role="radio" aria-checked={fontSize === item.id} onClick={() => fontSizes.select(item.id)}>{item.label}</button>)}
      </div>
      {fontSizes.error === "" ? null : <p className="form-error" role="alert">{fontSizes.error}</p>}
    </SettingsSection>
    <SettingsSection title="Thread display">
      <div className="rows">
        <SettingRow label="Stream replies" description="Display replies incrementally as they stream in.">
          <Switch label="Stream replies" checked={stream} change={setStream} />
        </SettingRow>
        {TOGGLES.map((item) => <SettingRow key={item.key} label={VIEW_CONTROLS[item.key].label} description={item.description}>
          <Switch label={VIEW_CONTROLS[item.key].label} checked={values[item.key] === "on"} change={(checked) => display.change(item.key, checked ? "on" : "off")} />
        </SettingRow>)}
      </div>
      {display.getSnapshot().error === "" ? null : <p className="form-error" role="alert">{display.getSnapshot().error}</p>}
    </SettingsSection>
    <SettingsSection title="Notifications">
      <div className="rows">
        <SettingRow label="Notify when unfocused" description={note === undefined ? NOTIFY_DESCRIPTION : `${NOTIFY_DESCRIPTION} ${note}`}>
          <Switch label="Notify when unfocused" checked={notify.enabled} change={(checked) => { perform(async () => { if (checked) await notifier.enable(); else notifier.disable(); }); }} />
        </SettingRow>
        {desktop ? null : <SettingRow label="Push to this browser" description={push.status in PUSH_NOTES ? `${PUSH_DESCRIPTION} ${PUSH_NOTES[push.status] ?? ""}` : PUSH_DESCRIPTION}>
          <Switch label="Push to this browser" checked={push.status === "on"} disabled={push.busy || push.status === "unavailable"} change={(checked) => { perform(async () => { if (checked) await browserPush.enable(); else await browserPush.disable(); }); }} />
        </SettingRow>}
      </div>
    </SettingsSection>
    <SettingsSection title="Version">
      <div className="rows">
        <SettingRow label="Use v4" description={`Switch this ${desktop ? "app" : "browser"} to the new interface. Both show the same threads. To come back, turn it off in the same place.`}>
          <Switch label="Use v4" checked={false} change={openV4} />
        </SettingRow>
      </div>
    </SettingsSection>
  </>;
}
