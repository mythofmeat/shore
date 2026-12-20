import { beforeEach, describe, expect, test } from "bun:test"
import type { ProviderDiscoveredModel } from "../../src/protocol/operations.ts"
import type { ChosenModel } from "../../src/ui/data/models.ts"
import type {
  ModelListing,
  ModelSettingsDetail,
  ModelSummary,
  ProviderModelListing,
  ThreadView,
} from "../../src/ui/data/types.ts"
import { project, thread } from "./made-up.ts"
import { HOLD, useShore } from "./shore.ts"

const page = useShore()

const models = () => import("../../src/ui/data/models.ts")

const OPUS = "anthropic:opus"
const HAIKU = "anthropic:haiku"

const model = (qualified_name: string, more: Partial<ModelSummary> = {}): ModelSummary => ({
  name: qualified_name,
  qualified_name,
  sdk: "anthropic",
  model_id: qualified_name,
  source: "static",
  hidden: false,
  favorite: false,
  ...more,
})

const listing = (more: Partial<ModelListing> = {}): ModelListing => ({
  models: {},
  active: OPUS,
  character_default: OPUS,
  roles: [{ role: "chat", model: OPUS, source: "character preference" }],
  include_hidden: false,
  favorites_only: false,
  favorite_count: 0,
  hidden_count: 0,
  ...more,
})

const effort = (applicability: "honored" | "ignored" = "honored") => ({
  key: "reasoning_effort",
  kind: "string" as const,
  applicability,
  suggestions: ["low", "high"],
  allow_custom: false,
})

const settings = (more: Partial<ModelSettingsDetail> = {}): ModelSettingsDetail => ({
  model: OPUS,
  provider: "anthropic",
  model_id: "opus",
  effective_sampler: { reasoning_effort: "high" },
  saved_global: null,
  saved_character: null,
  setting_schema: [{ ...effort(), key: "temperature", suggestions: ["0"] }, effort()],
  scopes: {},
  ...more,
})

const changed = { changed: true, scope: "character", model: "", provider: "", model_id: "", key: "", value: null }
const answered = { list_models: listing(), model_settings: settings() }

describe("models", () => {
  test("are called by what comes after their provider, and efforts by their level", async () => {
    const { effortName, shortModel } = await models()
    expect([shortModel("openrouter:a/b:free"), shortModel("opus")]).toEqual(["a/b:free", "opus"])
    expect([effortName("xhigh"), effortName("low")]).toEqual(["Extra high", "Low"])
  })

  test("are grouped by provider, with the favourites first", async () => {
    const { everyModel, modelGroups } = await models()
    const given = listing({
      models: {
        zai: [model("zai:b"), model("zai:a", { favorite: true })],
        empty: [],
        anthropic: [model(OPUS), model(HAIKU), model("anthropic:fable", { favorite: true })],
      },
    })
    const named = (groups: ReturnType<typeof modelGroups>) =>
      groups.map((group) => [group.name, ...group.models.map(({ qualified_name }) => qualified_name)])
    expect(named(modelGroups(given))).toEqual([
      ["Favourites", "anthropic:fable", "zai:a"],
      ["zai", "zai:b"],
      ["anthropic", HAIKU, OPUS],
    ])
    expect(named(modelGroups(given, "zai"))).toEqual([
      ["Favourites", "zai:a"],
      ["zai", "zai:b"],
    ])
    expect(everyModel(given).map(({ qualified_name }) => qualified_name)).toEqual([
      "anthropic:fable",
      HAIKU,
      OPUS,
      "zai:a",
      "zai:b",
    ])
  })

  test("say what they can do, as far as their provider tells", async () => {
    const { modelAbilities } = await models()
    const found = (model_id: string, more: Partial<ProviderDiscoveredModel> = {}): ProviderDiscoveredModel => ({
      source: "discovered",
      model_id,
      display_name: null,
      sdk: "anthropic",
      owned_by: null,
      context_length: null,
      max_output_tokens: 100,
      supports_tools: true,
      supports_images: true,
      supports_reasoning: false,
      supports_prompt_cache: null,
      discovered_at: "",
      ...more,
    })
    const own = (model_id: string, max_output_tokens: number | null) => ({
      source: "static" as const,
      name: model_id,
      qualified_name: model_id,
      model_id,
      sdk: "anthropic",
      max_output_tokens,
    })
    const given: ProviderModelListing = {
      provider: "anthropic",
      discovered: [found("other"), found("opus")],
      hidden: [found("old", { supports_tools: false, supports_images: null })],
      static: [own("other", 7), own("opus", 50), own("old", null)],
      include_hidden: true,
      cache: { fetched_at: null, model_count: 2 },
    }
    expect(modelAbilities(given, "opus")).toEqual({
      longest: 50,
      can: "Use tools and see pictures",
      cannot: "Think before answering",
    })
    expect(modelAbilities(given, "old")).toEqual({
      longest: 100,
      can: "",
      cannot: "Use tools and think before answering",
    })
    expect(modelAbilities(given, "gone")).toEqual({ longest: null, can: "", cannot: "" })
  })

  test("are listed without the hidden ones unless they're wanted", async () => {
    const { favourModel, useModels } = await models()
    page.answer({
      ...answered,
      favorite_model: { qualified_name: "", provider: "", model_id: "", favorite: true, changed: true, favorites: [] },
    })
    await page.hook(() => useModels())
    expect((await page.hook(useModels, true)).result.current).toEqual(listing())
    expect(page.asked("list_models")).toEqual([{ include_hidden: false }, { include_hidden: true }])
    await favourModel(model(OPUS))
    await favourModel(model(HAIKU, { favorite: true }))
    expect(page.asked("favorite_model")).toEqual([
      { name: OPUS, favorite: true },
      { name: HAIKU, favorite: false },
    ])
  })
})

describe("a character's usual model", () => {
  const usual = async () => {
    const { useUsualModel } = await models()
    return (await page.hook(useUsualModel)).result
  }

  test("comes with the efforts it has, and where it's from", async () => {
    page.answer(answered)
    expect((await usual()).current).toMatchObject({
      model: OPUS,
      effort: "high",
      levels: ["low", "high"],
      usual: "the one in the configuration",
      usualEffort: true,
      saving: false,
    })
    expect(page.asked("model_settings")).toContainEqual({ name: OPUS })

    for (const source of ["chat.model", "first in catalog"]) {
      page.client.clear()
      const roles = [
        { role: "memory", model: HAIKU, source: "other" },
        { role: "chat", model: OPUS, source },
      ]
      page.answer({
        list_models: listing({ roles }),
        model_settings: settings({
          effective_sampler: {},
          saved_character: { reasoning_effort: "low" },
          setting_schema: [effort("ignored")],
        }),
      })
      const { usual: from, effort: level, levels, usualEffort } = (await usual()).current
      expect([from, level, levels, usualEffort]).toEqual([undefined, undefined, [], false])
    }
  })

  test("can be chosen or left to the configuration, and the open thread is told", async () => {
    page.answer({ ...answered, switch_model: () => HOLD })
    const result = await usual()
    await page.acting(() => result.current.chooseModel(HAIKU))
    expect(page.asked("switch_model")).toEqual([{ name: HAIKU, include_hidden: true }])
    expect(result.current).toMatchObject({ model: HAIKU, saving: true })
    const { setUsualModel } = await models()
    page.answer({
      list_models: listing({ active: HAIKU }),
      reset_model: {
        target: "character",
        previous_provider: null,
        previous_model_id: null,
        active: null,
        reset_to: "",
      },
    })
    await setUsualModel(null)
    expect(page.asked("reset_model")).toEqual([{}])
    expect(page.asked("list_models")).not.toContainEqual({ include_hidden: true })
    expect(page.shore.workspace.getSnapshot().config).toMatchObject({ active_model: HAIKU })
  })

  test("has an effort of its own", async () => {
    page.answer({ ...answered, set_model_setting: () => HOLD })
    const result = await usual()
    await page.acting(() => result.current.chooseEffort("low"))
    expect(page.asked("set_model_setting")).toEqual([
      { key: "reasoning_effort", scope: "character", value: "low", name: OPUS },
    ])
    expect(result.current).toMatchObject({ effort: "low", saving: true })
  })

  test("is still asked for by Shore's own choice when there's none", async () => {
    const { character_default: _, ...none } = listing()
    page.answer({ list_models: none, model_settings: settings(), set_model_setting: changed })
    const result = await usual()
    expect(result.current.model).toBeUndefined()
    await page.acting(() => result.current.chooseEffort(null))
    expect(page.asked("set_model_setting")).toEqual([{ key: "reasoning_effort", scope: "character", value: null }])
    expect(result.current).toMatchObject({ effort: "high", saving: false })
  })
})

describe("the open thread's model", () => {
  const opened = async (more: Partial<ThreadView>, answers: Record<string, unknown> = {}) => {
    const { useThreadModel } = await models()
    page.answer({
      ...answered,
      list_threads: { character: "ada", threads: [thread("story", more)], current: "story" },
      list_projects: {
        character: "ada",
        projects: [project("garden", { name: "Garden", chat_model: HAIKU }), project("home", { name: "Home" })],
      },
      ...answers,
    })
    await page.acting(() => page.shore.workspace.refreshThreads())
    await page.acting(() => page.shore.workspace.refreshProjects())
    return (await page.hook(useThreadModel)).result
  }

  test("is the usual one unless another was chosen for it", async () => {
    expect((await opened({})).current).toMatchObject({
      model: OPUS,
      effort: "high",
      levels: ["low", "high"],
      usual: undefined,
      usualEffort: true,
      saving: false,
    })
    const own = { chat_model: HAIKU, reasoning_effort: "low" }
    expect((await opened(own)).current).toMatchObject({ usual: "ada’s usual model", usualEffort: false })
    expect((await opened({ ...own, project: "garden" })).current.usual).toBe("Garden’s model")
    expect((await opened({ ...own, project: "home" })).current.usual).toBe("ada’s usual model")
    expect((await opened({}, { list_models: listing({ active: null }) })).current.model).toBeUndefined()
  })

  test("is kept for this thread only, and shown as chosen meanwhile", async () => {
    const held = { thread_model: () => HOLD, thread_effort: () => HOLD }
    const first = await opened({}, held)
    await page.acting(() => first.current.chooseModel(HAIKU))
    expect(page.asked("thread_model")).toEqual([{ name: "story", model: HAIKU }])
    expect(first.current).toMatchObject({ model: HAIKU, effort: "high", saving: true })
    const second = await opened({}, held)
    await page.acting(() => second.current.chooseEffort("low"))
    expect(page.asked("thread_effort")).toEqual([{ name: "story", effort: "low" }])
    expect(second.current).toMatchObject({ model: OPUS, effort: "low", saving: true })
  })

  test("is read again once it's kept", async () => {
    const threads = { character: "ada", threads: [thread("story")], current: "story" }
    const result = await opened({}, { thread_model: threads, thread_effort: threads })
    const asked = () => page.asked("list_threads").length
    const before = asked()
    page.answer({ ...answered, list_models: listing({ active: HAIKU }), list_threads: threads, thread_model: threads })
    await page.acting(() => result.current.chooseModel(null))
    expect(page.shore.workspace.getSnapshot().config).toMatchObject({ active_model: HAIKU })
    expect(asked()).toBe(before + 1)
    page.answer({ ...answered, list_threads: threads, thread_effort: threads })
    await page.acting(() => result.current.chooseEffort(null))
    expect(asked()).toBe(before + 2)
  })
})

describe("a project's model", () => {
  const choosing = async (chosen: ChosenModel) => {
    const { useProjectModel } = await models()
    const choices: ChosenModel[] = []
    page.answer(answered)
    const { result } = await page.hook(() => useProjectModel(chosen, (next) => void choices.push(next)))
    return { choices, now: result.current }
  }

  test("is nobody's until it's chosen", async () => {
    const { choices, now } = await choosing({})
    expect(now).toMatchObject({
      model: undefined,
      effort: undefined,
      levels: ["low", "high"],
      usual: undefined,
      usualEffort: true,
      saving: false,
    })
    expect(page.asked("model_settings")).toContainEqual({ name: OPUS })
    now.chooseModel(HAIKU)
    now.chooseEffort("low")
    expect(choices).toEqual([{ model: HAIKU }, { effort: "low" }])
  })

  test("can have an effort of its own", async () => {
    const own = await choosing({ model: HAIKU })
    expect(own.now).toMatchObject({ model: HAIKU, effort: "high", usual: "ada’s usual model" })
    expect(page.asked("model_settings")).toContainEqual({ name: HAIKU })
    own.now.chooseEffort("low")
    own.now.chooseModel(null)
    expect(own.choices).toEqual([{ model: HAIKU, effort: "low" }, {}])
    const { choices, now } = await choosing({ model: HAIKU, effort: "low" })
    expect(now).toMatchObject({ effort: "low", usualEffort: false })
    now.chooseEffort(null)
    expect(choices).toEqual([{ model: HAIKU }])
  })
})

describe("a new thread's model", () => {
  beforeEach(async () => {
    const { useNewThreadChoices } = await import("../../src/ui/data/sending.ts")
    await page.acting(() => useNewThreadChoices.setState({ ada: {} }))
  })

  const starting = async (more: Partial<ModelListing> = {}, projectId?: string) => {
    const { useNewThreadModel } = await models()
    page.answer({
      list_models: listing(more),
      model_settings: settings(),
      list_projects: {
        character: "ada",
        projects: [
          project("garden", { name: "Garden", chat_model: HAIKU, reasoning_effort: "low" }),
          project("home", { name: "Home", reasoning_effort: "gone" }),
        ],
      },
    })
    await page.acting(() => page.shore.workspace.refreshProjects())
    return (await page.hook(() => useNewThreadModel("ada", projectId))).result
  }

  test("is the project's, the character's, or the one in use", async () => {
    const { model: active } = (await starting({ character_default: HAIKU })).current
    expect(active).toBe(HAIKU)
    page.client.clear()
    expect((await starting({}, "garden")).current).toMatchObject({ model: HAIKU, effort: "low", usualEffort: true })
    expect((await starting({}, "home")).current).toMatchObject({ model: OPUS, effort: "high", saving: false })
    const { character_default: _, ...none } = listing({ active: HAIKU })
    page.client.clear()
    page.answer({ list_models: none, model_settings: settings() })
    const { useNewThreadModel } = await models()
    expect((await page.hook(() => useNewThreadModel("ada", undefined))).result.current.model).toBe(HAIKU)
  })

  test("can be another one, with its own effort", async () => {
    const result = await starting({}, "garden")
    await page.acting(() => result.current.chooseEffort("high"))
    expect(result.current).toMatchObject({ model: HAIKU, effort: "high", usual: undefined, usualEffort: false })
    await page.acting(() => result.current.chooseModel(OPUS))
    expect(result.current).toMatchObject({ model: OPUS, effort: "low", usual: "Garden’s model", usualEffort: true })
    await page.acting(() => result.current.chooseEffort("high"))
    expect(result.current).toMatchObject({ model: OPUS, effort: "high" })
    await page.acting(() => result.current.chooseModel(null))
    expect(result.current).toMatchObject({ model: HAIKU, effort: "low", usual: undefined })
  })
})
