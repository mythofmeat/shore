import { useSyncExternalStore } from "react";
import { parseRoute, routeHash, SETTINGS_PAGES, type Route } from "./routing.ts";
import { readStored, writeStored } from "../stored.ts";

export { ACTIVITY_LISTS, SETTINGS_PAGES, type ActivityList, type Route, type SettingsPage } from "./routing.ts";

const CHAT: Route = { view: "chat" };

let current = parseRoute(location.hash);
let beforeSettings: { route: Route; character: string | undefined } = { route: CHAT, character: undefined };
const listeners = new Set<() => void>();
const characterHere = () => location.pathname.split("/")[2];

function show(route: Route): void {
  if (route.view === "settings" && current.view !== "settings") beforeSettings = { route: current, character: characterHere() };
  current = route;
  for (const listener of listeners) listener();
}

const syncRoute = () => { show(parseRoute(location.hash)); };
addEventListener("hashchange", syncRoute);
addEventListener("popstate", syncRoute);

export function subscribeRoute(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useRoute(): Route {
  return useSyncExternalStore(subscribeRoute, () => current);
}

export function navigate(route: Route, path = location.pathname): void {
  const hash = routeHash(route);
  if (route.view === "settings") writeStored(LAST_PAGE_KEY, route.page);
  if (location.pathname === path && (location.hash === hash || (hash === "" && location.hash === ""))) return;
  history.pushState(null, "", path + location.search + hash);
  show(parseRoute(hash));
}

export function replaceRoute(route: Route, path = location.pathname): void {
  history.replaceState(history.state, "", path + location.search + routeHash(route));
  show(parseRoute(routeHash(route)));
}

export function routeNow(): Route {
  return current;
}

export function onChat(): boolean {
  return current.view === "chat";
}

export function leaveSettings(): void {
  navigate(beforeSettings.character === characterHere() ? beforeSettings.route : CHAT);
}

export const LAST_PAGE_KEY = "shore.settings-page";

export function openSettings(hasCharacter = true): void {
  const stored = readStored(LAST_PAGE_KEY);
  const fallback = hasCharacter ? "models" : "providers";
  navigate({ view: "settings", page: SETTINGS_PAGES.find((item) => item.id === stored)?.id ?? fallback });
}
