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
export type ScheduledTab = "schedules" | "runs";
export type Route = { view: "chat" } | { view: "new" } | { view: "scheduled"; tab: ScheduledTab } | { view: "schedule"; name: string } | { view: "settings"; page: SettingsPage };

function scheduleNamed(hash: string): Route | undefined {
  const match = /^#schedule\/(.+)$/.exec(hash);
  if (match === null) return undefined;
  const raw = match[1] ?? "";
  try {
    return { view: "schedule", name: decodeURIComponent(raw) };
  } catch {
    return { view: "schedule", name: raw };
  }
}

export function routeHash(route: Route): string {
  switch (route.view) {
    case "chat": return "";
    case "new": return "#new";
    case "settings": return `#settings/${route.page}`;
    case "scheduled": return route.tab === "runs" ? "#scheduled/runs" : "#scheduled";
    case "schedule": return `#schedule/${encodeURIComponent(route.name)}`;
  }
}

export function parseRoute(hash: string): Route {
  if (hash === "#new") return { view: "new" };
  if (hash === "#scheduled") return { view: "scheduled", tab: "schedules" };
  if (hash === "#scheduled/runs") return { view: "scheduled", tab: "runs" };
  const schedule = scheduleNamed(hash);
  if (schedule !== undefined) return schedule;
  const match = /^#settings(?:\/([a-z]+))?$/.exec(hash);
  if (match === null) return { view: "chat" };
  const page = SETTINGS_PAGES.find((item) => item.id === match[1])?.id ?? "models";
  return { view: "settings", page };
}

