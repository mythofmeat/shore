import type { ChromeSnapshot } from "../workspace.ts";
import { Menu, type MenuItem } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import { perform } from "../app/state.ts";
import { liveProjects } from "../sidebar/order.ts";
import { useModelEffort } from "./effort.tsx";
import { ModelChipButton, ModelPicker, useModelListing, useModelPicking } from "./models.tsx";
import { chooseProject, newThreadChoices, useNewThreadChoice } from "./new_thread.ts";

function ProjectChip({ state, character, project, sending }: { state: ChromeSnapshot; character: string; project: string | undefined; sending: boolean }) {
  const projects = liveProjects(state.projects);
  if (project === undefined && projects.length === 0) return null;
  const name = project === undefined ? "No project" : state.projects.find((each) => each.id === project)?.name ?? project;
  const item = (label: string, id: string | undefined): MenuItem => ({ label, current: id === project, disabled: sending, onSelect: () => perform(() => chooseProject(character, project, id)) });
  return <Menu label="Project" items={[item("No project", undefined), "separator", ...projects.map((each) => item(each.name, each.id))]} align="start" placement="above" triggerClassName={`project-chip ${project === undefined ? "" : "on"}`}
    triggerLabel={`Project: ${name}. Choose a project`}
    trigger={<><Icon name="folder" size={14} /><span className="project-chip-name">{name}</span><Icon name="chevronUp" size={14} /></>} />;
}

export function NewThreadChips({ state, character, project, sending }: { state: ChromeSnapshot; character: string; project?: string | undefined; sending: boolean }) {
  const choice = useNewThreadChoice(character);
  const { listing } = useModelListing(state);
  const [picking, setPicking] = useModelPicking();
  const within = state.projects.find((each) => each.id === project);
  const model = choice.model ?? within?.chat_model ?? listing?.character_default;
  const { usual, fits } = useModelEffort(state, model);
  const effort = [choice.effort, within?.reasoning_effort].find((level) => level !== undefined && fits(level)) ?? usual;
  return <>
    <ProjectChip state={state} character={character} project={project} sending={sending} />
    <ModelChipButton model={model} effort={effort} disabled={state.status !== "ready"} open={() => setPicking(true)} />
    {picking ? <ModelPicker state={state} close={() => setPicking(false)} target={{ kind: "thread" }} scopes={false} title="Model for new thread" within={within ?? null} current={{ model: choice.model ?? null, effort: choice.effort ?? null }}
      pick={(picked) => newThreadChoices.set(character, { ...(picked.model === null ? {} : { model: picked.model }), ...(picked.effort === null ? {} : { effort: picked.effort }) })} /> : null}
  </>;
}
