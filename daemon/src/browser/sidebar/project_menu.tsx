import { useState, type ReactNode } from "react";
import type { ProjectView } from "../../protocol/operations.ts";
import { useRoute, type Route } from "../app/route.ts";
import { pinnedProjects, usePinnedProjects } from "../app/state.ts";
import { ArchiveProjectDialog, MoveProjectDialog } from "../pages/project_dialogs.tsx";
import { ProjectDialog } from "../pages/ProjectPage.tsx";
import type { MenuItem } from "../ui/controls.tsx";
import type { ChromeSnapshot } from "../workspace.ts";
import { folderNames, isFolderRoute } from "./order.ts";

export interface ProjectMenu { items: (project: ProjectView) => MenuItem[]; dialog: ReactNode }

export function openFolder(folder: string, go: (route: Route) => void): MenuItem {
  return { label: "Open folder", icon: "folders", onSelect: () => go({ view: "projects", folder }) };
}

export function useProjectMenu(state: ChromeSnapshot, go: (route: Route) => void): ProjectMenu {
  const character = state.character ?? "";
  const pinned = usePinnedProjects(character);
  const route = useRoute();
  const [asked, setAsked] = useState<{ kind: "edit" | "move" | "archive"; id: string } | null>(null);
  const disabled = state.status !== "ready";
  const close = () => setAsked(null);
  const project = state.projects.find((each) => each.id === asked?.id);
  return {
    items: ({ id, folder }) => {
      const on = pinned.includes(id);
      return [
        { label: "New thread", icon: "plus", onSelect: () => go({ view: "new", project: id }), disabled },
        ...(folder === undefined || isFolderRoute(route, folder) ? [] : [openFolder(folder, go)]),
        { label: "Edit project…", icon: "edit", onSelect: () => setAsked({ kind: "edit", id }), disabled },
        { label: on ? "Unpin" : "Pin to sidebar", icon: "pin", onSelect: () => pinnedProjects.set(character, id, !on) },
        { label: folder === undefined ? "Move to folder…" : "Move to another folder…", icon: "move", onSelect: () => setAsked({ kind: "move", id }), disabled },
        "separator",
        { label: "Archive…", icon: "archive", onSelect: () => setAsked({ kind: "archive", id }), disabled, danger: true },
      ];
    },
    dialog: project === undefined ? null
      : asked?.kind === "edit" ? <ProjectDialog state={state} project={project} folders={folderNames(state.projects)} close={close} />
      : asked?.kind === "move" ? <MoveProjectDialog project={project} folders={folderNames(state.projects)} close={close} />
      : <ArchiveProjectDialog state={state} project={project} close={close} />,
  };
}
