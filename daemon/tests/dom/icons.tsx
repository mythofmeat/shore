import type { IconName } from "../../src/browser/ui/icons.tsx";

const NAMES: readonly IconName[] = [
  "plus", "search", "panel", "menu", "close", "more", "copy", "quote", "edit", "regenerate", "shuffle", "like", "dislike", "branch", "trash", "attach", "send", "stop",
  "chevronDown", "chevronUp", "chevronLeft", "chevronRight",
  "check", "alert", "terminal", "chat", "settings", "back", "person", "people", "pin", "image", "video", "audio", "folder", "folders", "hide", "show", "archive", "star", "download", "upload",
  "refresh", "compact", "label", "pause", "play", "lock", "info", "expand", "calendar", "reply", "clock", "dot", "filter", "activity", "reminder", "quiet", "move",
  "unarchive", "ban", "some", "trigger",
];

let shapes: Map<string, IconName> | undefined;

async function knownShapes(): Promise<Map<string, IconName>> {
  if (shapes !== undefined) return shapes;
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { Icon } = await import("../../src/browser/ui/icons.tsx");
  const host = document.createElement("div");
  shapes = new Map(NAMES.map((name) => {
    host.innerHTML = renderToStaticMarkup(<Icon name={name} />);
    return [host.querySelector("svg")?.innerHTML ?? "", name];
  }));
  return shapes;
}

export async function iconsIn(root: ParentNode): Promise<string[]> {
  const known = await knownShapes();
  return [...root.querySelectorAll("svg")].map((svg) => `${known.get(svg.innerHTML) ?? "?"} ${svg.getAttribute("width") ?? "?"}`);
}
