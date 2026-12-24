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
export const ACTIVITY_LISTS = ["scheduled", "triggers", "wakes", "quiet", "wrote"] as const;
export type ActivityList = (typeof ACTIVITY_LISTS)[number];
export type Route = { view: "chat" } | { view: "new"; project?: string } | { view: "activity"; list?: ActivityList | undefined; project?: string | undefined } | { view: "archived" } | { view: "hidden" } | { view: "projects"; folder?: string } | { view: "project"; id: string } | { view: "settings"; page: SettingsPage };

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
    case "activity": {
      const { list = "scheduled", project } = route;
      return project !== undefined ? `#activity/${list}/${encodeURIComponent(project)}` : list === "scheduled" ? "#activity" : `#activity/${list}`;
    }
    case "archived": return "#archived";
    case "hidden": return "#hidden";
    case "projects": return route.folder === undefined ? "#projects" : `#projects/${encodeURIComponent(route.folder)}`;
    case "project": return `#project/${encodeURIComponent(route.id)}`;
    case "settings": return `#settings/${route.page}`;
  }
}

export function parseRoute(hash: string): Route {
  if (hash === "#new") return { view: "new" };
  const [activity, list, project] = /^#activity(?:\/([a-z]+)(?:\/(.*))?)?$/.exec(hash) ?? [];
  if (activity !== undefined) return { view: "activity", list: ACTIVITY_LISTS.find((each) => each === list), project: project === undefined ? undefined : decoded(project) };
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

export function startingPlace(path: string, kept: string | null): { character: string | null; thread: string | null } {
  const address = path === "/" || path === "/workspace" ? kept ?? "" : path;
  const [character, thread] = address.startsWith("/workspace/") ? address.slice("/workspace/".length).split("/").map(decodeURIComponent) : [];
  return { character: character || null, thread: thread || null };
}
