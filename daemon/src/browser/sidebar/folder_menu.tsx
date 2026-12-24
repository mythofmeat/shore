import { useState, type ReactNode } from "react";
import { replaceRoute, routeNow } from "../app/route.ts";
import { pinnedFolders, usePinnedFolders } from "../app/state.ts";
import { removeFolder, RenameFolderDialog } from "../pages/project_dialogs.tsx";
import { ProjectDialog } from "../pages/ProjectPage.tsx";
import { useAction } from "../settings/shared.tsx";
import type { MenuItem } from "../ui/controls.tsx";
import type { ChromeSnapshot } from "../workspace.ts";
import { folderKey, folderNames, isFolderRoute, projectsIn } from "./order.ts";

export interface FolderMenu { items: (folder: string) => MenuItem[]; dialog: ReactNode }

export function useFolderMenu(state: ChromeSnapshot): FolderMenu {
  const character = state.character ?? "";
  const pinned = usePinnedFolders(character);
  const { busy, run } = useAction();
  const [asked, setAsked] = useState<{ kind: "new" | "rename"; folder: string } | null>(null);
  const disabled = state.status !== "ready";
  const close = () => setAsked(null);
  const renamed = (from: string, to: string) => {
    pinnedFolders.rename(character, folderKey(from), folderKey(to));
    if (isFolderRoute(routeNow(), from)) replaceRoute({ view: "projects", folder: to });
  };
  const remove = async (folder: string) => {
    const said = await removeFolder(folder, projectsIn(state.projects, folder).length);
    pinnedFolders.set(character, folderKey(folder), false);
    if (isFolderRoute(routeNow(), folder)) replaceRoute({ view: "projects" });
    return said;
  };
  return {
    items: (folder) => {
      const on = pinned.includes(folderKey(folder));
      return [
        { label: "New project here…", icon: "plus", onSelect: () => setAsked({ kind: "new", folder }), disabled },
        { label: "Rename folder…", icon: "edit", onSelect: () => setAsked({ kind: "rename", folder }), disabled },
        { label: on ? "Unpin" : "Pin to sidebar", icon: "pin", onSelect: () => pinnedFolders.set(character, folderKey(folder), !on) },
        "separator",
        { label: "Remove folder", icon: "close", onSelect: () => void run(async () => await remove(folder)), disabled: disabled || busy },
      ];
    },
    dialog: asked === null ? null
      : asked.kind === "new" ? <ProjectDialog state={state} folder={asked.folder} folders={folderNames(state.projects)} close={close} />
      : <RenameFolderDialog folder={asked.folder} renamed={(to) => renamed(asked.folder, to)} close={close} />,
  };
}
