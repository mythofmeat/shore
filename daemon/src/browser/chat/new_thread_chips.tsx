import { useState } from "react";
import type { ChromeSnapshot } from "../workspace.ts";
import { useOperation } from "../settings/shared.tsx";
import { Menu, type MenuItem } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import { navigate } from "../app/route.ts";
import { ModelPicker, shortModel, useModelListing } from "./models.tsx";
import { newThreadChoices, useNewThreadChoice, type NewThreadChoice } from "./new_thread.ts";

const EFFORT = "reasoning_effort";

function NewThreadEffort({ state, character, model, choice }: { state: ChromeSnapshot; character: string; model: string; choice: NewThreadChoice }) {
  const settings = useOperation(state, "model_settings", { name: model }, [], true);
  const detail = settings.data !== undefined && "setting_schema" in settings.data && settings.data.model === model ? settings.data : undefined;
  const entry = detail?.setting_schema.find((item) => item.key === EFFORT);
  if (detail === undefined || entry?.applicability !== "honored" || entry.suggestions.length === 0) return null;
  const effective = detail.effective_sampler[EFFORT];
  const current = choice.effort ?? (typeof effective === "string" ? effective : undefined);
  const items: MenuItem[] = [
    ...entry.suggestions.map((level) => ({ label: level, ...(level === current ? { detail: "Current" } : {}), onSelect: () => newThreadChoices.set(character, { ...choice, effort: level }) })),
    ...(choice.effort === undefined ? [] : ["separator" as const, { label: "Reset to default", onSelect: () => newThreadChoices.set(character, choice.model === undefined ? {} : { model: choice.model }) }]),
  ];
  return <Menu label="Reasoning effort" items={items} align="start" placement="above" triggerClassName="effort-chip"
    triggerLabel={`Reasoning effort: ${current ?? "default"}. Change reasoning effort`}
    trigger={<><span className="effort-name">Effort</span>{" "}<span>{current ?? "default"}</span><Icon name="chevronUp" size={14} /></>} />;
}

function ProjectChip({ state, project }: { state: ChromeSnapshot; project: string }) {
  const name = state.projects.find((each) => each.id === project)?.name ?? project;
  return <span className="project-chip" title={`The new thread goes in ${name}`}>
    <Icon name="folder" size={14} /><span>{name}</span>
    <button type="button" className="project-chip-remove" aria-label={`Don’t put it in ${name}`} onClick={() => navigate({ view: "new" })}><Icon name="close" size={12} /></button>
  </span>;
}

export function NewThreadChips({ state, character, project }: { state: ChromeSnapshot; character: string; project?: string | undefined }) {
  const choice = useNewThreadChoice(character);
  const { listing } = useModelListing(state);
  const [picking, setPicking] = useState(false);
  const model = choice.model ?? listing?.character_default;
  return <>
    {project === undefined ? null : <ProjectChip state={state} project={project} />}
    <button type="button" className="model-chip" aria-label={`Chat model: ${model ?? "unknown"}. Choose a model`} title="Choose a model" disabled={state.status !== "ready"} onClick={() => setPicking(true)}>
      <span className="mono">{model === undefined ? "…" : shortModel(model)}</span><Icon name="chevronUp" size={14} />
    </button>
    {model === undefined ? null : <NewThreadEffort key={model} state={state} character={character} model={model} choice={choice} />}
    {picking ? <ModelPicker state={state} close={() => setPicking(false)} target={{ kind: "thread" }} scopes={false} title="Model for the new thread" current={model ?? null}
      pick={(picked) => newThreadChoices.set(character, picked === null ? {} : { model: picked })} /> : null}
  </>;
}
