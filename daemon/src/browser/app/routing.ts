export const SETTINGS_PAGES = [
  { id: "models", label: "Models", group: "Chat" },
  { id: "characters", label: "Characters", group: "Chat" },
  { id: "appearance", label: "Appearance", group: "Chat" },
  { id: "keyboard", label: "Keyboard shortcuts", group: "Chat" },
  { id: "providers", label: "Providers", group: "Account" },
  { id: "usage", label: "Usage & limits", group: "Account" },
  { id: "devices", label: "Devices", group: "Account" },
  { id: "configuration", label: "Configuration", group: "Advanced" },
  { id: "export", label: "Export & import", group: "Advanced" },
  { id: "diagnostics", label: "Diagnostics", group: "Advanced" },
] as const;
export type SettingsPage = (typeof SETTINGS_PAGES)[number]["id"];
export type Route = { view: "chat" } | { view: "new"; project?: string } | { view: "activity" } | { view: "archived" } | { view: "hidden" } | { view: "projects"; folder?: string } | { view: "project"; id: string } | { view: "settings"; page: SettingsPage };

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
    case "hidden": return "#hidden";
    case "projects": return route.folder === undefined ? "#projects" : `#projects/${encodeURIComponent(route.folder)}`;
    case "project": return `#project/${encodeURIComponent(route.id)}`;
    case "settings": return `#settings/${route.page}`;
  }
}

export function parseRoute(hash: string): Route {
  if (hash === "#new") return { view: "new" };
  if (hash === "#activity") return { view: "activity" };
  if (hash === "#archived") return { view: "archived" };
  if (hash === "#hidden") return { view: "hidden" };
  if (hash === "#projects") return { view: "projects" };
  const [, view, raw = ""] = /^#(new|projects|project)\/(.+)$/.exec(hash) ?? [];
  if (view === "new") return { view, project: decoded(raw) };
  if (view === "projects") return { view, folder: decoded(raw) };
  if (view === "project") return { view, id: decoded(raw) };
  const match = /^#settings(?:\/([a-z]+))?$/.exec(hash);
  if (match === null) return { view: "chat" };
  const page = SETTINGS_PAGES.find((item) => item.id === match[1])?.id ?? "models";
  return { view: "settings", page };
}
