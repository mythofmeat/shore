export const SETTINGS_PAGES = [
  { id: "models", label: "Models", group: "Chat" },
  { id: "characters", label: "Characters", group: "Chat" },
  { id: "appearance", label: "Appearance", group: "Chat" },
  { id: "keyboard", label: "Keyboard shortcuts", group: "Chat" },
  { id: "providers", label: "Providers", group: "Daemon" },
  { id: "usage", label: "Usage & budgets", group: "Daemon" },
  { id: "configuration", label: "Configuration", group: "Daemon" },
  { id: "devices", label: "Devices", group: "Daemon" },
  { id: "segments", label: "Segments", group: "Advanced" },
  { id: "diagnostics", label: "Diagnostics", group: "Advanced" },
  { id: "traces", label: "Traces & call log", group: "Advanced" },
  { id: "tools", label: "Tool runner", group: "Advanced" },
  { id: "texts", label: "Texts for the model", group: "Advanced" },
  { id: "export", label: "Export and import", group: "Advanced" },
  { id: "debug", label: "Debug", group: "Advanced" },
] as const;
export type SettingsPage = (typeof SETTINGS_PAGES)[number]["id"];
export type Route = { view: "chat" } | { view: "wakes" } | { view: "scheduled" } | { view: "settings"; page: SettingsPage };

export function parseRoute(hash: string): Route {
  if (hash === "#wakes") return { view: "wakes" };
  if (hash === "#scheduled") return { view: "scheduled" };
  const match = /^#settings(?:\/([a-z]+))?$/.exec(hash);
  if (match === null) return { view: "chat" };
  const page = SETTINGS_PAGES.find((item) => item.id === match[1])?.id ?? "models";
  return { view: "settings", page };
}

