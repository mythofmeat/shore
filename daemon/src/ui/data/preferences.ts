import { create } from "zustand"
import { daemonSettings, KeptSettings } from "../../browser/kept_settings.ts"
import { NOTIFY_KEY } from "../../browser/notifications.ts"
import { connection } from "./shore"
import { browserStorage } from "./storage"

type Preference<Value> = { key: string; read: (kept: string | null) => Value; write: (value: Value) => string }

const flag = (key: string, initial: boolean): Preference<boolean> => ({
  key,
  read: (kept) => (kept === null ? initial : kept === "true"),
  write: String,
})

const shown = (key: string, initial: boolean): Preference<boolean> => ({
  key,
  read: (kept) => (kept === null ? initial : kept === "on"),
  write: (on) => (on ? "on" : "off"),
})

const oneOf = <Value extends string>(key: string, initial: Value, ...others: Value[]): Preference<Value> => ({
  key,
  read: (kept) => others.find((each) => each === kept) ?? initial,
  write: (value) => value,
})

const text = (key: string, initial: string): Preference<string> => ({
  key,
  read: (kept) => kept ?? initial,
  write: (value) => value,
})

function parsed(kept: string | null): unknown {
  try {
    return JSON.parse(kept ?? "")
  } catch {
    return undefined
  }
}

const strings = (value: unknown) => (Array.isArray(value) ? value.filter((each) => typeof each === "string") : [])

const byCharacter = (value: unknown) =>
  Object.fromEntries(Object.entries(new Object(value)).map(([name, ids]) => [name, strings(ids)]))

const json = <Value>(key: string, from: (value: unknown) => Value): Preference<Value> => ({
  key,
  read: (kept) => from(parsed(kept)),
  write: (value) => JSON.stringify(value),
})

const everywhere = {
  theme: oneOf("shore.theme", "default", "light", "fog"),
  textSize: oneOf("shore.font-size", "default", "small", "large", "larger"),
  messageFont: oneOf("shore.message-font", "serif", "sans"),
  enterSends: flag("shore.enter-sends", true),
  vim: flag("shore.vim-mode", false),
  streams: flag("shore.stream", true),
  shortcuts: text("shore.key-bindings", ""),
  byProject: flag("shore.sidebar.by-project", false),
  waitingFolded: flag("shore.sidebar.waiting-collapsed", false),
  recentFolded: flag("shore.sidebar.recent-collapsed", false),
  pinnedCharacters: json("shore.characters.pinned", strings),
  pinnedProjects: json("shore.projects.pinned", byCharacter),
  foldedProjects: json("shore.projects.collapsed", byCharacter),
  showTimes: shown("shore.view.v1.timestamps", true),
  showThinking: shown("shore.view.v1.thinking", true),
  showTools: shown("shore.view.v1.tools", true),
  showPictures: shown("shore.view.v1.images", true),
  showModel: shown("shore.view.v1.metadata", false),
  showNotes: shown("shore.view.v1.notes", true),
  showUsage: oneOf("shore.view.v1.usage", "off", "always", "warn"),
  budget: text("shore.view.v1.budget", "auto"),
}

const perBrowser = {
  sidebarOpen: flag("shore.sidebar", true),
  sidebarWidth: text("shore.sidebar-width", ""),
  deviceAddress: text("shore.device-address", ""),
}

const preferences = { ...everywhere, ...perBrowser }

type Preferences = { [Name in keyof typeof preferences]: ReturnType<(typeof preferences)[Name]["read"]> }

const toggled = (names: string[], name: string) =>
  names.includes(name) ? names.filter((each) => each !== name) : [...names, name]

const keys = (group: Record<string, { key: string }>) => Object.values(group).map(({ key }) => key)

export const kept = new KeptSettings(
  browserStorage(),
  { everywhere: keys(everywhere), perBrowser: [...keys(perBrowser), NOTIFY_KEY] },
  daemonSettings,
  () => connection.status === "ready",
  () => usePreferences.setState(readAll()),
)

function readAll() {
  return Object.fromEntries(
    Object.entries(preferences).map(([name, { key, read }]) => [name, read(kept.getItem(key))]),
  ) as Preferences
}

export const usePreferences = create<Preferences>()(readAll)

export function setPreference<Name extends keyof Preferences>(name: Name, value: Preferences[Name]) {
  const { key, write } = preferences[name] as unknown as Preference<Preferences[Name]>
  kept.setItem(key, write(value))
  usePreferences.setState({ [name]: value })
}

export function toggleNamed(name: "pinnedProjects" | "foldedProjects", character: string, id: string) {
  const all = usePreferences.getState()[name]
  setPreference(name, { ...all, [character]: toggled(all[character] ?? [], id) })
}

export function togglePinnedCharacter(name: string) {
  setPreference("pinnedCharacters", toggled(usePreferences.getState().pinnedCharacters, name))
}

const sync = () => void kept.sync().catch(() => undefined)

connection.subscribe(({ kind }) => kind === "status" && sync())
addEventListener("focus", sync)
addEventListener("storage", () => usePreferences.setState(readAll()))
