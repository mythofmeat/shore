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
export type Route = { view: "chat" } | { view: "new"; project?: string } | { view: "activity" } | { view: "archived" } | { view: "project"; id: string } | { view: "settings"; page: SettingsPage };

function decoded(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function routeHash(route: Route): string {
  switch (route.view) {
    case "chat": return "";
    case "new": return route.project === undefined ? "#new" : `#new/${encodeURIComponent(route.project)}`;
    case "activity": return "#activity";
    case "archived": return "#archived";
    case "project": return `#project/${encodeURIComponent(route.id)}`;
    case "settings": return `#settings/${route.page}`;
  }
}

export function parseRoute(hash: string): Route {
  if (hash === "#new") return { view: "new" };
  if (hash === "#activity") return { view: "activity" };
  if (hash === "#archived") return { view: "archived" };
  const named = /^#(new|project)\/(.+)$/.exec(hash);
  if (named !== null) return named[1] === "new" ? { view: "new", project: decoded(named[2] ?? "") } : { view: "project", id: decoded(named[2] ?? "") };
  const match = /^#settings(?:\/([a-z]+))?$/.exec(hash);
  if (match === null) return { view: "chat" };
  const page = SETTINGS_PAGES.find((item) => item.id === match[1])?.id ?? "models";
  return { view: "settings", page };
}
