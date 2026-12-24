import { useState, useSyncExternalStore } from "react";
import type { ChromeSnapshot } from "../workspace.ts";
import { Menu, type MenuItem } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import { perform } from "../app/state.ts";
import { folderNames, liveProjects } from "../sidebar/order.ts";
import { ProjectDialog } from "../pages/ProjectPage.tsx";
import { useModelEffort } from "./effort.tsx";
import { ModelChipButton, ModelPicker, useModelListing, useModelPicking } from "./models.tsx";
import { chooseProject, newThreadChoices, useNewThreadChoice } from "./new_thread.ts";

export function ProjectChoice({ state, character, project }: { state: ChromeSnapshot; character: string; project: string | undefined }) {
  const starting = useSyncExternalStore(newThreadChoices.subscribe, () => newThreadChoices.starting);
  const projects = liveProjects(state.projects);
  const [making, setMaking] = useState(false);
  const name = project === undefined ? undefined : state.projects.find((each) => each.id === project)?.name ?? project;
  const item = (label: string, id: string | undefined): MenuItem => ({ label, current: id === project, disabled: starting, onSelect: () => perform(() => chooseProject(character, project, id)) });
  return <><Menu label="Project" items={[item("No project", undefined), "separator", ...projects.map((each) => item(each.name, each.id)), { label: "New project…", icon: "plus", disabled: starting || state.status !== "ready", onSelect: () => setMaking(true) }]} align="center" triggerClassName={`button project-choice ${name === undefined ? "" : "on"}`}
    triggerLabel={name === undefined ? "Choose a project" : `Project: ${name}. Choose a project`}
    trigger={<><Icon name="folder" size={16} /><span className="project-choice-name">{name ?? "Choose a project"}</span><Icon name="chevronDown" size={14} /></>} />
    {making ? <ProjectDialog state={state} folders={folderNames(state.projects)} made={(id) => perform(() => chooseProject(character, project, id))} close={() => setMaking(false)} /> : null}</>;
}

export function NewThreadChips({ state, character, project }: { state: ChromeSnapshot; character: string; project?: string | undefined }) {
  const choice = useNewThreadChoice(character);
  const { listing } = useModelListing(state);
  const [picking, setPicking] = useModelPicking();
  const within = state.projects.find((each) => each.id === project);
  const model = choice.model ?? within?.chat_model ?? listing?.character_default;
  const { usual, fits } = useModelEffort(state, model);
  const effort = [choice.effort, within?.reasoning_effort].find((level) => level !== undefined && fits(level)) ?? usual;
  return <>
    <ModelChipButton model={model} effort={effort} disabled={state.status !== "ready"} open={() => setPicking(true)} />
    {picking ? <ModelPicker state={state} close={() => setPicking(false)} target={{ kind: "thread" }} scopes={false} title="Model for new thread" within={within ?? null} current={{ model: choice.model ?? null, effort: choice.effort ?? null }}
      pick={(picked) => newThreadChoices.set(character, { ...(picked.model === null ? {} : { model: picked.model }), ...(picked.effort === null ? {} : { effort: picked.effort }) })} /> : null}
  </>;
}
