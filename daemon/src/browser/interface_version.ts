import { UI_PATH } from "../web/pages.ts";

export const INTERFACE_KEY = "shore.interface";
export const STAY = "?v3";

const PAGES: Readonly<Record<string, string>> = { projects: "projects", activity: "activity", archived: "archived", hidden: "hidden", new: "new" };

export interface Address { pathname: string; search: string; hash: string }

export function addressInV4({ pathname, hash }: Pick<Address, "pathname" | "hash">): string {
  const [, character, thread] = /^\/workspace\/([^/]+)\/([^/]+)$/.exec(pathname) ?? [];
  const [, view = "", id] = /^#([a-z]+)(?:\/([^/]+))?/.exec(hash) ?? [];
  if (view === "settings") return `${UI_PATH}/settings/${id ?? "characters"}`;
  if (character === undefined || thread === undefined) return `${UI_PATH}/${hash}`;
  const place = `${UI_PATH}/c/${character}`;
  if (view === "project" && id !== undefined) return `${place}/projects/${id}`;
  const page = PAGES[view];
  return page === undefined ? `${place}/t/${thread}${hash}` : `${place}/${page}`;
}

export function redirection(kept: string | null, address: Address): string | undefined {
  const here = /^\/(?:workspace(?:\/.*)?)?$/.test(address.pathname);
  return here && kept === "v4" && address.search !== STAY ? addressInV4(address) : undefined;
}
