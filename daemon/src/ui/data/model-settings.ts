import { modelSettingControl } from "../../browser/model_forms.ts"
import { useAction, useOperation, type Asking } from "./operations"
import { run, workspace } from "./shore"
import type { ModelSettingSchemaEntry, ModelSettingsDetail } from "./types"
import { sentence } from "./words"

export type SettingScope = "character" | "global"

const words: Record<string, { name: string; note: string }> = {
  reasoning_effort: { name: "Effort", note: "How hard it thinks before it answers." },
  reasoning_budget_tokens: { name: "Thinking budget", note: "The most tokens it may spend on thinking." },
  reasoning_replay: { name: "Earlier thinking", note: "Whether it’s shown its own thinking from earlier turns." },
  temperature: { name: "Temperature", note: "Higher is more varied, from 0 to 2." },
  top_p: { name: "Top P", note: "How much of the likely wording it picks from, from 0 to 1." },
  max_output_tokens: { name: "Longest reply", note: "In tokens, including its thinking." },
  max_tool_rounds: { name: "Tool rounds", note: "The most times it may use tools in one turn. Empty means no limit." },
  supports_images: { name: "Pictures", note: "Whether it can see them. Shore finds out by itself if you don’t say." },
  cache_ttl: { name: "Prompt cache", note: "How long the provider keeps the conversation cached, like 5m or 1h." },
  cache_keepalive: { name: "Keep the cache alive", note: "How often to renew it while you’re away, like 4m. Or off." },
  cache_keepalive_pings: { name: "Cache renewals", note: "How many times to renew it after each reply." },
  sdk: { name: "Protocol", note: "How Shore talks to the provider." },
  openrouter_routing: { name: "OpenRouter routing", note: "Which providers OpenRouter may use, as JSON." },
  gemini_thinking_mode: { name: "Thinking setting", note: "Level for Gemini 3 and later, budget for older ones." },
  zai_clear_reasoning: { name: "Forget earlier thinking", note: "Leave out its thinking from earlier turns." },
}

const order = Object.keys(words)

const optionNames: Record<string, string> = { true: "Yes", false: "No", all: "All of it", none: "None of it" }

export interface ModelSetting {
  key: string
  name: string
  note: string
  kind: "choice" | "text" | "number" | "json"
  options: string[]
  stored: string
  usual: string
}

const asText = (value: unknown) => {
  if (value === null || value === undefined) return ""
  return typeof value === "string" ? value : JSON.stringify(value, null, 2)
}

const isSet = (value: unknown) => value !== null && value !== undefined

export const optionName = (key: string, value: string) =>
  key === "sdk" ? value : (optionNames[value] ?? sentence(value))

function kindOf(entry: ModelSettingSchemaEntry): ModelSetting["kind"] {
  const control = modelSettingControl(entry)
  if (control.kind === "json") return "json"
  if (control.kind === "boolean" || (control.kind === "string" && control.choices !== undefined)) return "choice"
  return control.kind === "string" ? "text" : "number"
}

function noteOn(entry: ModelSettingSchemaEntry, detail: ModelSettingsDetail, scope: SettingScope, character: string) {
  const { note = "" } = words[entry.key] ?? {}
  const own = detail.saved_character?.[entry.key]
  const shared = detail.saved_global?.[entry.key]
  if (entry.applicability === "ignored") return "This provider doesn’t use it."
  if (scope === "global" && isSet(own)) return `${note} ${character} has their own: ${asText(own)}.`.trim()
  if (scope === "character" && !isSet(own) && isSet(shared)) return `${note} Set for everyone.`.trim()
  return note
}

export function modelSettings(detail: ModelSettingsDetail, scope: SettingScope, character: string): ModelSetting[] {
  const saved = scope === "global" ? detail.saved_global : detail.saved_character
  return detail.setting_schema
    .filter(({ key, applicability }) => {
      if (applicability === "ignored") return isSet(saved?.[key])
      return applicability !== "rejected"
    })
    .toSorted((a, b) => order.indexOf(a.key) - order.indexOf(b.key))
    .map((entry) => {
      const { key } = entry
      const elsewhere = scope === "global" && isSet(detail.saved_character?.[key])
      return {
        key,
        name: words[key]?.name ?? sentence(key.replaceAll("_", " ")),
        note: noteOn(entry, detail, scope, character),
        kind: kindOf(entry),
        options: entry.suggestions,
        stored: asText(saved?.[key]),
        usual: elsewhere || isSet(saved?.[key]) ? "" : asText(detail.effective_sampler[key]),
      }
    })
}

function parsed({ name, kind, options }: ModelSetting, text: string): unknown {
  if (text === "") return null
  if (kind === "json") {
    try {
      return JSON.parse(text)
    } catch {
      throw new Error(`${name} isn’t valid JSON.`)
    }
  }
  if (kind === "number") {
    const number = Number(text)
    if (!Number.isFinite(number)) throw new Error(`${name} needs a number.`)
    return number
  }
  return kind === "choice" && options.includes("true") ? text === "true" : text
}

export async function saveModelSetting(model: string, setting: ModelSetting, scope: SettingScope, text: string) {
  const value = parsed(setting, text)
  const { warning } = await run("set_model_setting", { key: setting.key, scope, value, name: model })
  if (warning !== undefined) workspace.report(warning)
}

export function useModelSettings(model: string | undefined, asking?: Asking<"model_settings">) {
  const { data, error } = useOperation("model_settings", model === undefined ? {} : { name: model }, asking)
  return { detail: data !== undefined && "setting_schema" in data ? data : undefined, error }
}

export const useSaveModelSetting = (model: string, setting: ModelSetting, scope: SettingScope) =>
  useAction((text: string) => saveModelSetting(model, setting, scope, text))
