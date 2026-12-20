import { configAt } from "../../browser/settings_forms.ts"
import { useCharacter } from "./live"
import { shortModel } from "./models"
import { useOperation } from "./operations"
import { providerName } from "./providers"
import { run } from "./shore"
import type { ConfigSchemaEntry, ConfigSources } from "./types"
import { matching, sentence } from "./words"

export interface ConfigSetting {
  key: string
  name: string
  part: string
  note: string
  kind: "switch" | "choice" | "choices" | "lines" | "text"
  options: string[]
  value: string
  values: string[]
  hidden: boolean
  unit: string
  secret: boolean
  restart: boolean
}

export interface ConfigGroup {
  id: string
  kind: "shore" | "provider" | "model"
  name: string
  about: string
  settings: ConfigSetting[]
}

const shoreGroups: Record<string, { name: string; about: string }> = {
  chat: { name: "Chat", about: "Your name, fallback model, timestamps" },
  wakes: { name: "Reminders", about: "Whether characters wake up for them" },
  compaction: { name: "Summing up", about: "How much stays, labels, pushing to git" },
  marks: { name: "Likes and dislikes", about: "The tags to pick from" },
  images: { name: "Pictures", about: "Size, format and quality" },
  tools: { name: "Tools", about: "Which ones characters have, and their limits" },
  notifications: { name: "Notifications", about: "From Shore itself, through ntfy or a command" },
  plan_limits: { name: "Subscription limits", about: "When a Claude or Antigravity plan runs low" },
  usage: { name: "Usage", about: "When a day starts" },
  daemon: { name: "Server", about: "Address, encryption, shutting down" },
}

const partNames: Record<string, string> = {
  "images.read": "Read from files",
  "images.upload": "Sent by you",
  "images.mcp": "From MCP tools",
  "daemon.web": "Web",
  "plan_limits.five_hour": "Five-hour limit",
  "plan_limits.seven_day": "Weekly limit",
}

const order = Object.keys(shoreGroups)
const IN_THE_FILE_ONLY = "texts"

const pathOf = (key: string) =>
  (key.match(/"(?:[^"\\]|\\.)*"|[^.]+/g) ?? []).map((part) =>
    part.startsWith('"') ? (JSON.parse(part) as string) : part,
  )

const sizes = { GiB: 1024 ** 3, MiB: 1024 ** 2, KiB: 1024, GB: 1e9, MB: 1e6, KB: 1e3 }

export function sizeText(bytes: number) {
  const unit = Object.entries(sizes).find(([, size]) => bytes > 0 && bytes % size === 0)
  return unit === undefined ? String(bytes) : `${bytes / unit[1]} ${unit[0]}`
}

export function bytesIn(text: string) {
  const [, amount, unit = ""] = /^([\d.]+)\s*([kmg]i?b)$/i.exec(text.trim()) ?? []
  const size = Object.entries(sizes).find(([name]) => name.toLowerCase() === unit.toLowerCase())?.[1]
  return amount === undefined || size === undefined ? text : String(Math.round(Number(amount) * size))
}

function asText(value: unknown, entry: ConfigSchemaEntry) {
  if (value === null || value === undefined) return ""
  if (typeof value === "number" && entry.units === "bytes") return sizeText(value)
  return typeof value === "string" ? value : JSON.stringify(value)
}

const asTexts = (value: unknown) =>
  Array.isArray(value) ? value.map((item) => (typeof item === "string" ? item : JSON.stringify(item))) : []

function kindOf(entry: ConfigSchemaEntry, value: unknown, options: string[]): ConfigSetting["kind"] {
  if (entry.kind === "boolean") return typeof value === "boolean" ? "switch" : "choice"
  if (entry.kind === "enum") return "choice"
  if (entry.kind === "list") return options.length > 0 ? "choices" : "lines"
  return "text"
}

function settingOf(
  entry: ConfigSchemaEntry,
  path: string[],
  depth: number,
  now: unknown,
  usual: unknown,
  sources: ConfigSources,
): ConfigSetting {
  const value = configAt(now, entry.key)
  const normally = configAt(usual, entry.key)
  const values = asTexts(value)
  const offered = entry.source === undefined ? entry.values : sources[entry.source]
  const { description = "" } = entry
  const changed = normally !== null && JSON.stringify(value) !== JSON.stringify(normally)
  const saysDefault = !changed || /\bdefaults? to\b|by default/i.test(description)
  const normal = Array.isArray(normally) ? asTexts(normally).join(", ") : asText(normally, entry)
  return {
    key: entry.key,
    name: path.slice(depth).join("."),
    part: path.slice(0, -1).join("."),
    note: saysDefault || normal === "" ? description : `${description} Defaults to ${normal}.`,
    kind: kindOf(entry, value, offered),
    options: entry.kind === "list" ? [...new Set([...offered, ...(offered.length > 0 ? values : [])])] : offered,
    value: entry.secret ? "" : asText(value, entry),
    values,
    hidden: entry.secret && asText(value, entry) !== "",
    unit: entry.units ?? "",
    secret: entry.secret,
    restart: entry.restart_required,
  }
}

function groupOf(path: string[]): Omit<ConfigGroup, "settings"> & { depth: number } {
  const [first = "", second = ""] = path
  if (first === "providers") {
    return { id: `${first}.${second}`, kind: "provider", name: providerName(second), about: "", depth: 2 }
  }
  if (first === "chat" && path.length > 2) {
    const about = providerName(second.split(":", 1)[0] ?? "")
    return { id: `${first}.${second}`, kind: "model", name: shortModel(second), about, depth: 2 }
  }
  const words = shoreGroups[first] ?? { name: sentence(first.replaceAll("_", " ")), about: "" }
  return { id: first, kind: "shore", ...words, depth: 1 }
}

const shownAt = ({ key, settable }: ConfigSchemaEntry) =>
  settable && !key.includes("<") && pathOf(key)[0] !== IN_THE_FILE_ONLY

export function configGroups(
  entries: ConfigSchemaEntry[],
  sources: ConfigSources,
  now: unknown,
  usual: unknown,
): ConfigGroup[] {
  const groups = new Map<string, ConfigGroup>()
  for (const entry of entries.filter(shownAt)) {
    const path = pathOf(entry.key)
    const { depth, ...group } = groupOf(path)
    const known = groups.get(group.id) ?? { ...group, settings: [] }
    known.settings.push(settingOf(entry, path, depth, now, usual, sources))
    groups.set(group.id, known)
  }
  const place = ({ id }: ConfigGroup) => (order.includes(id) ? order.indexOf(id) : order.length)
  return [...groups.values()].toSorted((one, other) => place(one) - place(other) || one.name.localeCompare(other.name))
}

export function partsOf(settings: ConfigSetting[]) {
  const parts = [...new Set(settings.map(({ part }) => part))]
  return parts.map((part) => ({
    part,
    name: partNames[part] ?? "",
    settings: settings.filter((setting) => setting.part === part),
  }))
}

export function settingsMatching(groups: ConfigGroup[], query: string) {
  const matches = matching(query)
  return groups
    .map((group) => ({
      ...group,
      settings: group.settings.filter(({ key, note }) => matches(key, note, group.name)),
    }))
    .filter(({ settings }) => settings.length > 0)
}

export function useConfiguration() {
  const schema = useOperation("config_schema", {}, { saysItself: true })
  const view = useOperation("config", {}, { saysItself: true })
  const error = schema.error ?? view.error
  if (schema.data === undefined || view.data === undefined || "set" in view.data) return { groups: undefined, error }
  return {
    groups: configGroups(schema.data.schema, schema.data.sources, view.data.config, view.data.defaults),
    error,
  }
}

export function useOwnConfiguration() {
  const name = useCharacter()
  const { data } = useOperation("character_info", { name }, { enabled: name !== "", saysItself: true })
  return data?.name === name && data.has_config_override
    ? `${name} has their own configuration file. What it says is shown here, and changing that here changes it there.`
    : undefined
}

export function useConfigKeys(enabled: boolean) {
  const { data } = useOperation("config_schema", {}, { enabled, saysItself: true })
  return data?.schema.filter(shownAt).map(({ key }) => key)
}

export const useConfigCheck = () => useOperation("config_check", {}).data

export const useConfigPreview = () => useOperation("config_reload", {}, { saysItself: true })

export const reloadConfig = () => run("config_reload", { apply: true })

export const useTools = () => useOperation("tools", {}).data

export async function saveConfig({ key, unit, restart }: ConfigSetting, text: string) {
  const result = await run("config", { key, value: unit === "bytes" ? bytesIn(text) : text })
  const inUse = "set" in result ? result.masked_by_preference : null
  if (inUse !== null) return `Saved. ${shortModel(inUse)} stays in use here, because it was chosen directly.`
  return restart ? "Saved. It applies once Shore restarts." : undefined
}
