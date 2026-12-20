import { describe, expect, test } from "bun:test"
import { settingSchema } from "../../src/llm/settings.ts"
import type { ModelSettingSchemaEntry, ModelSettingsDetail } from "../../src/ui/data/types.ts"
import { HOLD, refusal, useShore } from "./shore.ts"

const page = useShore()

const settings = () => import("../../src/ui/data/model-settings.ts")

const entry = (key: string, more: Partial<ModelSettingSchemaEntry> = {}): ModelSettingSchemaEntry => ({
  key,
  kind: "number",
  applicability: "honored",
  suggestions: [],
  allow_custom: true,
  ...more,
})

const detail = (schema: ModelSettingSchemaEntry[], more: Partial<ModelSettingsDetail> = {}): ModelSettingsDetail => ({
  model: "anthropic:opus",
  provider: "anthropic",
  model_id: "opus",
  effective_sampler: {},
  saved_global: null,
  saved_character: null,
  setting_schema: schema,
  scopes: {},
  ...more,
})

describe("a model's settings", () => {
  test("all have a name of their own, in an order that makes sense", async () => {
    const { modelSettings } = await settings()
    const schema = settingSchema("anthropic").map((each) => ({ ...each, applicability: "honored" as const }))
    const every = modelSettings(detail(schema.toReversed()), "character", "Ada")
    expect(every.slice(0, 3).map(({ name }) => name)).toEqual(["Effort", "Thinking budget", "Earlier thinking"])
    expect(every.length).toBe(schema.length)
    expect(every.filter(({ note }) => note === "").map(({ key }) => key)).toEqual([])
  })

  test("leave out what the model refuses, and what its provider ignores unless it's set", async () => {
    const { modelSettings } = await settings()
    const schema = [
      entry("temperature", { applicability: "rejected" }),
      entry("top_p", { applicability: "ignored" }),
      entry("cache_ttl", { applicability: "ignored" }),
      entry("new_thing", { applicability: "always" }),
    ]
    const shown = modelSettings(detail(schema, { saved_character: { top_p: 0.5 } }), "character", "Ada")
    expect(shown.map(({ name, note, stored }) => [name, note, stored])).toEqual([
      ["New thing", "", ""],
      ["Top P", "This provider doesn’t use it.", "0.5"],
    ])
  })

  test("are chosen, typed or counted, whichever suits them", async () => {
    const { modelSettings } = await settings()
    const kinds = modelSettings(
      detail([
        entry("supports_images", { kind: "boolean", suggestions: ["true", "false"] }),
        entry("sdk", { kind: "string", allow_custom: false, suggestions: ["anthropic", "openai"] }),
        entry("reasoning_effort", { kind: "string" }),
        entry("cache_ttl", { kind: "duration" }),
        entry("openrouter_routing", { kind: "json_object" }),
        entry("temperature"),
        entry("max_tool_rounds", { kind: "u32" }),
      ]),
      "character",
      "Ada",
    )
    expect(Object.fromEntries(kinds.map(({ key, kind }) => [key, kind]))).toEqual({
      supports_images: "choice",
      sdk: "choice",
      reasoning_effort: "text",
      cache_ttl: "text",
      openrouter_routing: "json",
      temperature: "number",
      max_tool_rounds: "number",
    })
  })

  test("show what's kept, or else what's used, and where it comes from", async () => {
    const { modelSettings } = await settings()
    const usual = "Higher is more varied, from 0 to 2."
    const shown = (more: Partial<ModelSettingsDetail>, scope: "character" | "global") => {
      const given = detail([entry("temperature")], { effective_sampler: { temperature: 0.7 }, ...more })
      return modelSettings(given, scope, "Ada").map(({ note, stored, usual: used }) => [note, stored, used])[0]
    }
    expect(shown({}, "character")).toEqual([usual, "", "0.7"])
    expect(shown({ saved_character: { temperature: 1 } }, "character")).toEqual([usual, "1", ""])
    expect(shown({ saved_character: { temperature: 1 } }, "global")).toEqual([`${usual} Ada has their own: 1.`, "", ""])
    expect(shown({ saved_character: { temperature: null } }, "global")).toEqual([usual, "", "0.7"])
    expect(shown({ saved_global: { temperature: 0 } }, "global")).toEqual([usual, "0", ""])
    expect(shown({ saved_global: { temperature: 0 } }, "character")).toEqual([`${usual} Set for everyone.`, "", "0.7"])
    const both = { saved_global: { temperature: 0 }, saved_character: { temperature: 1 } }
    expect(shown(both, "character")).toEqual([usual, "1", ""])
  })

  test("are written out as they'd be typed", async () => {
    const { modelSettings, optionName } = await settings()
    const schema = [entry("openrouter_routing", { kind: "json_object" }), entry("cache_ttl", { kind: "duration" })]
    const kept = { openrouter_routing: { only: ["a"] }, cache_ttl: "5m" }
    const shown = modelSettings(detail(schema, { saved_character: kept }), "character", "Ada")
    expect(shown.map(({ stored }) => stored)).toEqual(["5m", JSON.stringify({ only: ["a"] }, null, 2)])
    expect([
      optionName("supports_images", "true"),
      optionName("reasoning_replay", "none"),
      optionName("reasoning_effort", "high"),
      optionName("sdk", "openai"),
    ]).toEqual(["Yes", "None of it", "High", "openai"])
  })
})

describe("changing a model's setting", () => {
  const change = async (more: Partial<ModelSettingSchemaEntry>, text: string) => {
    const { modelSettings, saveModelSetting } = await settings()
    const [setting] = modelSettings(detail([entry("temperature", more)]), "character", "Ada")
    if (setting === undefined) throw new Error("no setting")
    const failed = await refusal(saveModelSetting("anthropic:opus", setting, "global", text))
    return failed ?? (page.asked("set_model_setting").at(-1) as { value: unknown }).value
  }

  const saved = { changed: true, scope: "global", model: "", provider: "", model_id: "", key: "", value: null }

  test("sends the value it stands for", async () => {
    page.answer({ set_model_setting: saved })
    expect(await change({}, "0.5")).toBe(0.5)
    expect(page.asked("set_model_setting")).toEqual([
      { key: "temperature", scope: "global", value: 0.5, name: "anthropic:opus" },
    ])
    const choice = { kind: "boolean" as const, suggestions: ["true", "false"] }
    expect([
      await change({}, ""),
      await change(choice, "true"),
      await change(choice, "false"),
      await change({ kind: "string", allow_custom: false, suggestions: ["low", "high"] }, "low"),
      await change({ kind: "duration", suggestions: ["true"] }, "5m"),
      await change({ kind: "json_object" }, '{"only":["a"]}'),
    ]).toEqual([null, true, false, "low", "5m", { only: ["a"] }])
  })

  test("says what's wrong with it, and what Shore warns about", async () => {
    page.answer({ set_model_setting: { ...saved, warning: "That's a lot." } })
    expect(await change({}, "warm")).toBe("Temperature needs a number.")
    expect(await change({ kind: "json_object" }, "{")).toBe("Temperature isn’t valid JSON.")
    expect(page.error()).toBe("")
    await change({}, "2")
    expect(page.error()).toBe("That's a lot.")
  })

  test("is done on its page", async () => {
    const { modelSettings, useModelSettings, useSaveModelSetting } = await settings()
    const given = detail([entry("temperature")])
    page.answer({ model_settings: given, set_model_setting: saved })
    const shown = await page.hook(useModelSettings, "anthropic:opus")
    expect(shown.result.current.detail).toEqual(given)
    expect(page.asked("model_settings")).toEqual([{ name: "anthropic:opus" }])
    const [setting] = modelSettings(given, "character", "Ada")
    if (setting === undefined) throw new Error("no setting")
    const { result } = await page.hook(() => useSaveModelSetting("anthropic:opus", setting, "character"))
    await page.acting(() => result.current.mutateAsync("1"))
    expect(page.asked("set_model_setting")).toMatchObject([{ scope: "character", value: 1 }])
  })

  test("asks about the open thread's model when none is named, and waits for an answer about one model", async () => {
    const { useModelSettings } = await settings()
    page.answer({ model_settings: { overview: true, character: "ada", roles: [] } })
    const { result } = await page.hook(useModelSettings, undefined)
    expect(page.asked("model_settings")).toEqual([{}])
    expect(result.current.detail).toBeUndefined()
    page.answer(() => HOLD)
    expect((await page.hook(useModelSettings, "other")).result.current.detail).toBeUndefined()
  })
})
