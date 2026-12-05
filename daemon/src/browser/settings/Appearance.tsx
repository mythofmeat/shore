import type { ChromeSnapshot } from "../workspace.ts";
import { VIEW_CONTROLS, type ViewKey } from "../preferences.ts";
import type { NotifyPermission } from "../notifications.ts";
import type { PushStatus } from "../web_push.ts";
import { FONT_SIZES } from "../font_size.ts";
import { THEMES } from "../theme.ts";
import { Switch } from "../ui/controls.tsx";
import { browserPush, display, fontSizes, notifier, perform, STREAM_KEY, themes, useDisplay, useFontSize, useNotifications, usePush, useTheme } from "../app/state.ts";
import { useStoredFlag } from "../ui/hooks.ts";
import { SettingRow, SettingsSection } from "./layout.tsx";

const TOGGLES: readonly { key: ViewKey; description: string }[] = [
  { key: "timestamps", description: "Show the time next to each message." },
  { key: "thinking", description: "Show a collapsed Reasoning note above replies that include it." },
  { key: "tools", description: "Show tool calls and their results as expandable lines." },
  { key: "subagent", description: "Show subagents working while a reply streams." },
  { key: "images", description: "Show images attached to messages and returned by tools." },
  { key: "metadata", description: "Show the model, token counts and timing under replies." },
  { key: "notes", description: "Show the words Shore put with each message for the model, such as the time, your status, and what a wake opened with." },
];

const NOTIFY_DESCRIPTION = "When this tab isn’t focused, show a desktop notification and a count in the tab title for new replies, messages sent from wakes, and errors.";
const NOTIFY_NOTES: Partial<Record<NotifyPermission, string>> = {
  unavailable: "This browser only allows desktop notifications over HTTPS or localhost, so only the tab title count is shown.",
  denied: "Notifications are blocked for this site in the browser’s settings, so only the tab title count is shown.",
};
const PUSH_DESCRIPTION = "Have the daemon push replies, messages sent from wakes and errors to this browser even when Shore isn’t open, through the browser’s own push service, encrypted so only this browser can read them. Signing this browser out stops them. While this is on, it stands in for the notification above.";
const PUSH_NOTES: Partial<Record<PushStatus, string>> = {
  unavailable: "This browser can’t take pushes here: it needs HTTPS or localhost, and on an iPhone or iPad, Shore added to the Home Screen.",
  blocked: "Notifications are blocked for this site in the browser’s settings.",
};
const NOTIFY_UNDECIDED = "The browser hasn’t allowed desktop notifications for this site yet, so only the tab title count is shown. Turn this off and on again to be asked.";

export function AppearancePage(_: { state: ChromeSnapshot }) {
  const theme = useTheme();
  const fontSize = useFontSize();
  const values = useDisplay();
  const store = themes;
  const [stream, setStream] = useStoredFlag(STREAM_KEY, true);
  const notify = useNotifications();
  const push = usePush();
  const note = notify.permission === "default" ? notify.enabled ? NOTIFY_UNDECIDED : undefined : NOTIFY_NOTES[notify.permission];
  return <>
    <p className="settings-description">The daemon keeps the theme, text size and thread display, so every browser and device shows the same. Notifications are chosen for each browser.</p>
    <SettingsSection title="Theme">
      <div className="theme-grid" role="radiogroup" aria-label="Theme">
        {THEMES.map((item) => <button key={item.id} type="button" role="radio" aria-checked={theme === item.id} className={`theme-card ${theme === item.id ? "on" : ""}`} onClick={() => store.select(item.id)}>
          <span className="theme-swatch" data-theme={item.id}><span className="theme-swatch-bar" /><span className="theme-swatch-line" /><span className="theme-swatch-line short" /><span className="theme-swatch-dot" /></span>
          <span className="theme-name">{item.label}</span>
          <span className="theme-description">{item.description}</span>
        </button>)}
      </div>
      {store.error === "" ? null : <p className="form-error" role="alert">{store.error}</p>}
    </SettingsSection>
    <SettingsSection title="Text size">
      <div className="segmented" role="radiogroup" aria-label="Text size">
        {FONT_SIZES.map((item) => <button key={item.id} type="button" role="radio" aria-checked={fontSize === item.id} onClick={() => fontSizes.select(item.id)}>{item.label}</button>)}
      </div>
      {fontSizes.error === "" ? null : <p className="form-error" role="alert">{fontSizes.error}</p>}
    </SettingsSection>
    <SettingsSection title="Thread display">
      <div className="rows">
        <SettingRow label="Stream replies" description="Show replies as they’re written instead of all at once.">
          <Switch label="Stream replies" checked={stream} change={setStream} />
        </SettingRow>
        {TOGGLES.map((item) => <SettingRow key={item.key} label={VIEW_CONTROLS[item.key].label} description={item.description}>
          <Switch label={VIEW_CONTROLS[item.key].label} checked={values[item.key] === "on"} change={(checked) => display.change(item.key, checked ? "on" : "off")} />
        </SettingRow>)}
      </div>
      {display.getSnapshot().error === "" ? null : <p className="form-error" role="alert">{display.getSnapshot().error}</p>}
    </SettingsSection>
    <SettingsSection title="Notifications" description="A new browser starts with your latest choice.">
      <div className="rows">
        <SettingRow label="Notify when unfocused" description={note === undefined ? NOTIFY_DESCRIPTION : `${NOTIFY_DESCRIPTION} ${note}`}>
          <Switch label="Notify when unfocused" checked={notify.enabled} change={(checked) => { perform(async () => { if (checked) await notifier.enable(); else notifier.disable(); }); }} />
        </SettingRow>
        <SettingRow label="Push to this browser" description={push.status in PUSH_NOTES ? `${PUSH_DESCRIPTION} ${PUSH_NOTES[push.status] ?? ""}` : PUSH_DESCRIPTION}>
          <Switch label="Push to this browser" checked={push.status === "on"} disabled={push.busy || push.status === "unavailable"} change={(checked) => { perform(async () => { if (checked) await browserPush.enable(); else await browserPush.disable(); }); }} />
        </SettingRow>
      </div>
    </SettingsSection>
  </>;
}
