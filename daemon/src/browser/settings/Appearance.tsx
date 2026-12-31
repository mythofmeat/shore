import type { ChromeSnapshot } from "../workspace.ts";
import { VIEW_CONTROLS, type ViewKey } from "../preferences.ts";
import type { PushStatus } from "../web_push.ts";
import { FONT_SIZES } from "../font_size.ts";
import { THEMES } from "../theme.ts";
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

const NOTIFY = "Notify this device";
const NOTIFY_DESCRIPTION = "Show desktop notifications for unread replies, reminders, and errors.";
const NOTIFY_UNDECIDED = "Notification permission has not been granted yet. Toggle off and on again to prompt for permission.";
const NOTIFY_DENIED = "Notifications are blocked in your browser or system settings.";
const PUSH_DESCRIPTION = "Send push notifications to this browser for unread replies, reminders, and errors, even when Shore is closed. Signing out disables push notifications.";
const PUSH_NOTES: Partial<Record<PushStatus, string>> = {
  unavailable: "Push notifications are unavailable here (requires HTTPS or localhost; on iOS/iPadOS, add Shore to the Home Screen).",
  blocked: "Notifications are blocked in browser settings.",
};

function noted(description: string, note: string | undefined): string {
  return note === undefined ? description : `${description} ${note}`;
}

function PushRow() {
  const push = usePush();
  return <SettingRow label={NOTIFY} description={noted(PUSH_DESCRIPTION, PUSH_NOTES[push.status])}>
    <Switch label={NOTIFY} checked={push.status === "on"} disabled={push.busy || push.status === "unavailable"} change={(checked) => { perform(async () => { if (checked) await browserPush.enable(); else await browserPush.disable(); }); }} />
  </SettingRow>;
}

function NotifyRow() {
  const { enabled, permission } = useNotifications();
  if (permission === "unavailable") return <PushRow />;
  return <SettingRow label={NOTIFY} description={noted(NOTIFY_DESCRIPTION, permission === "denied" ? NOTIFY_DENIED : enabled && permission === "default" ? NOTIFY_UNDECIDED : undefined)}>
    <Switch label={NOTIFY} checked={enabled} change={(checked) => { perform(async () => { if (checked) await notifier.enable(); else notifier.disable(); }); }} />
  </SettingRow>;
}

export function AppearancePage(_: { state: ChromeSnapshot }) {
  const theme = useTheme();
  const fontSize = useFontSize();
  const values = useDisplay();
  const store = themes;
  const [stream, setStream] = useStoredFlag(STREAM_KEY, true);
  return <>
    <p className="settings-description">Theme, text size, and thread display settings sync across your devices. Notification settings apply to {isDesktopApp() ? "this app" : "this browser"}.</p>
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
        <NotifyRow />
      </div>
    </SettingsSection>
  </>;
}
