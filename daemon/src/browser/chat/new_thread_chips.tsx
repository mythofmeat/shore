import type { ChromeSnapshot } from "../workspace.ts";
import { useOperation } from "../settings/shared.tsx";
import { Menu, type MenuItem } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import { EFFORT_MENU_EVENT } from "../app/intents.ts";
import { currentBindings } from "../app/shortcuts.ts";
import { perform } from "../app/state.ts";
import { withKeys } from "../ui/keys.tsx";
import { liveProjects } from "../sidebar/order.ts";
import { useEffortRequest } from "./effort.tsx";
import { ModelPicker, shortModel, useModelListing, useModelPicking } from "./models.tsx";
import { chooseProject, newThreadChoices, useNewThreadChoice, type NewThreadChoice } from "./new_thread.ts";

const EFFORT = "reasoning_effort";

function NewThreadEffort({ state, character, model, unlisted, choice }: { state: ChromeSnapshot; character: string; model: string | undefined; unlisted: string | undefined; choice: NewThreadChoice }) {
  const settings = useOperation(state, "model_settings", { name: model ?? "" }, [], model !== undefined);
  const detail = settings.data !== undefined && "setting_schema" in settings.data && settings.data.model === model ? settings.data : undefined;
  const entry = detail?.setting_schema.find((item) => item.key === EFFORT);
  const available = detail !== undefined && entry?.applicability === "honored" && entry.suggestions.length > 0;
  const settled = model === undefined ? unlisted !== undefined : !settings.loading && (detail !== undefined || settings.error !== "");
  const requested = useEffortRequest(available, settled, model === undefined ? unlisted ?? "" : settings.error);
  if (!available) return null;
  const effective = detail.effective_sampler[EFFORT];
  const current = choice.effort ?? (typeof effective === "string" ? effective : undefined);
  const items: MenuItem[] = [
    ...entry.suggestions.map((level) => ({ label: level, ...(level === current ? { detail: "Current", current: true } : {}), onSelect: () => newThreadChoices.set(character, { ...choice, effort: level }) })),
    ...(choice.effort === undefined ? [] : ["separator" as const, { label: "Reset to default", onSelect: () => newThreadChoices.set(character, choice.model === undefined ? {} : { model: choice.model }) }]),
  ];
  return <Menu label="Reasoning effort" items={items} align="start" placement="above" openEvent={EFFORT_MENU_EVENT} keys={currentBindings().effort[0]} defaultOpen={requested} triggerClassName="effort-chip"
    triggerLabel={`Reasoning effort: ${current ?? "default"}. Change reasoning effort`}
    trigger={<><span className="effort-name">Effort</span>{" "}<span>{current ?? "default"}</span><Icon name="chevronUp" size={14} /></>} />;
}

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
  const { listing, error } = useModelListing(state);
  const [picking, setPicking] = useModelPicking();
  const model = choice.model ?? listing?.character_default;
  const unlisted = error !== "" ? error : listing === undefined ? undefined : "Choose a model first.";
  return <>
    <ProjectChip state={state} character={character} project={project} sending={sending} />
    <button type="button" className="model-chip" aria-label={`Chat model: ${model ?? "unknown"}. Choose a model`} title={withKeys("Choose a model", currentBindings().model[0])} disabled={state.status !== "ready"} onClick={() => setPicking(true)}>
      <span className="mono">{model === undefined ? "…" : shortModel(model)}</span><Icon name="chevronUp" size={14} />
    </button>
    <NewThreadEffort state={state} character={character} model={model} unlisted={unlisted} choice={choice} />
    {picking ? <ModelPicker state={state} close={() => setPicking(false)} target={{ kind: "thread" }} scopes={false} title="Model for new thread" current={model ?? null}
      pick={(picked) => newThreadChoices.set(character, picked === null ? {} : { model: picked })} /> : null}
  </>;
}
