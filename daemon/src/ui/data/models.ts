import { useLive, useProject, useThread } from "./live"
import { useModelSettings } from "./model-settings"
import { useAction, useOperation } from "./operations"
import { useNewThreadChoices } from "./sending"
import { run, workspace } from "./shore"
import type { ModelListing, ModelSummary, ProviderModelListing } from "./types"
import { listed as wordsFor, sentence } from "./words"

const EFFORT = "reasoning_effort"

export const shortModel = (name: string) => name.slice(name.indexOf(":") + 1)

const effortNames: Record<string, string> = { xhigh: "Extra high" }

export const effortName = (level: string) => effortNames[level] ?? sentence(level)

const byName = (a: ModelSummary, b: ModelSummary) => a.qualified_name.localeCompare(b.qualified_name)

export const everyModel = ({ models }: ModelListing) => Object.values(models).flat().toSorted(byName)

export function modelGroups({ models: listed }: ModelListing, only?: string) {
  const models = Object.fromEntries(Object.entries(listed).filter(([name]) => only === undefined || name === only))
  const every = Object.values(models).flat().toSorted(byName)
  const providers = Object.entries(models).map(([name, own]) => ({
    name,
    models: own.filter(({ favorite }) => !favorite).toSorted(byName),
  }))
  return [{ name: "Favourites", models: every.filter(({ favorite }) => favorite) }, ...providers].filter(
    (group) => group.models.length > 0,
  )
}

export function modelAbilities({ static: configured, discovered, hidden }: ProviderModelListing, id: string) {
  const found = [...discovered, ...hidden].find((model) => model.model_id === id)
  const own = configured.find((model) => model.model_id === id)
  const abilities = [
    { does: "use tools", able: found?.supports_tools },
    { does: "see pictures", able: found?.supports_images },
    { does: "think before answering", able: found?.supports_reasoning },
    { does: "reuse a prompt cache", able: found?.supports_prompt_cache },
  ]
  const those = (wanted: boolean) =>
    sentence(wordsFor(abilities.filter(({ able }) => able === wanted).map(({ does }) => does)))
  return {
    longest: own?.max_output_tokens ?? found?.max_output_tokens ?? null,
    can: those(true),
    cannot: those(false),
  }
}

export const useModels = (hidden = false) => useOperation("list_models", { include_hidden: hidden }).data

function useEfforts(model: string | undefined) {
  const { detail } = useModelSettings(model)
  const effort = detail?.setting_schema.find(({ key }) => key === EFFORT)
  const usual = detail?.effective_sampler[EFFORT]
  return {
    levels: effort?.applicability === "honored" ? effort.suggestions : [],
    usual: typeof usual === "string" ? usual : undefined,
    chosen: typeof detail?.saved_character?.[EFFORT] === "string",
  }
}

export interface ModelChoice {
  model: string | undefined
  effort: string | undefined
  levels: string[]
  usual: string | undefined
  usualEffort: boolean
  saving: boolean
  chooseModel: (model: string | null) => void
  chooseEffort: (effort: string | null) => void
}

const usualOf = (character: string, project: { name: string; chat_model?: string } | undefined) =>
  project?.chat_model === undefined ? `${character}’s usual model` : `${project.name}’s model`

async function noteOpenModel() {
  const { active } = await run("list_models", { include_hidden: false })
  workspace.noteActiveModel(active)
}

export async function setUsualModel(name: string | null) {
  await (name === null ? run("reset_model", {}) : run("switch_model", { name, include_hidden: true }))
  await noteOpenModel()
}

export const favourModel = ({ qualified_name: name, favorite }: ModelSummary) =>
  run("favorite_model", { name, favorite: !favorite })

export function useUsualModel(): ModelChoice {
  const listing = useModels()
  const current = listing?.character_default
  const { levels, usual, chosen } = useEfforts(current)
  const fromConfiguration = listing?.roles.some(
    ({ source }) => source === "chat.model" || source === "first in catalog",
  )
  const model = useAction(setUsualModel)
  const effort = useAction((value: string | null) =>
    run("set_model_setting", {
      key: EFFORT,
      scope: "character",
      value,
      ...(current === undefined ? {} : { name: current }),
    }),
  )
  return {
    model: (model.isPending ? model.variables : undefined) ?? current,
    effort: (effort.isPending ? effort.variables : undefined) ?? usual,
    levels,
    usual: fromConfiguration === false ? "the one in the configuration" : undefined,
    usualEffort: !chosen,
    saving: model.isPending || effort.isPending,
    chooseModel: model.mutate,
    chooseEffort: effort.mutate,
  }
}

export function useThreadModel(): ModelChoice {
  const { id, character } = useLive((live) => ({ id: live.thread ?? "", character: live.character ?? "" }))
  const thread = useThread(id)
  const project = useProject(thread?.project)
  const listing = useModels()
  const { levels, usual } = useEfforts(undefined)

  const model = useAction(async (name: string | null) => {
    await run("thread_model", { name: id, model: name })
    await noteOpenModel()
    await workspace.refreshThreads()
  })
  const effort = useAction(async (level: string | null) => {
    await run("thread_effort", { name: id, effort: level })
    await workspace.refreshThreads()
  })

  return {
    model: (model.isPending ? model.variables : undefined) ?? listing?.active ?? undefined,
    effort: (effort.isPending ? effort.variables : undefined) ?? usual,
    levels,
    usual: thread?.chat_model === undefined ? undefined : usualOf(character, project),
    usualEffort: thread?.reasoning_effort === undefined,
    saving: model.isPending || effort.isPending,
    chooseModel: model.mutate,
    chooseEffort: effort.mutate,
  }
}

export interface ChosenModel {
  model?: string
  effort?: string
}

const withEffort = (model: string | undefined, effort: string | null): ChosenModel => ({
  ...(model === undefined ? {} : { model }),
  ...(effort === null ? {} : { effort }),
})

export function useProjectModel(chosen: ChosenModel, choose: (chosen: ChosenModel) => void): ModelChoice {
  const character = useLive((live) => live.character ?? "")
  const listing = useModels()
  const { levels, usual } = useEfforts(chosen.model ?? listing?.character_default ?? undefined)
  return {
    model: chosen.model,
    effort: chosen.effort ?? (chosen.model === undefined ? undefined : usual),
    levels,
    usual: chosen.model === undefined ? undefined : usualOf(character, undefined),
    usualEffort: chosen.effort === undefined,
    saving: false,
    chooseModel: (name) => choose(name === null ? {} : { model: name }),
    chooseEffort: (effort) => choose(withEffort(chosen.model, effort)),
  }
}

export function useNewThreadModel(character: string, projectId: string | undefined): ModelChoice {
  const choice = useNewThreadChoices((choices) => choices[character]) ?? {}
  const project = useProject(projectId)
  const listing = useModels()
  const model = choice.model ?? project?.chat_model ?? listing?.character_default ?? listing?.active ?? undefined
  const { levels, usual } = useEfforts(model)
  const projectEffort = levels.find((level) => level === project?.reasoning_effort)
  return {
    model,
    effort: choice.effort ?? projectEffort ?? usual,
    levels,
    usual: choice.model === undefined ? undefined : usualOf(character, project),
    usualEffort: choice.effort === undefined,
    saving: false,
    chooseModel: (name) => useNewThreadChoices.setState({ [character]: name === null ? {} : { model: name } }),
    chooseEffort: (effort) => useNewThreadChoices.setState({ [character]: withEffort(choice.model, effort) }),
  }
}
