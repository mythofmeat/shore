import { SETTINGS_PAGES, type SettingsPage } from "../../browser/app/routing.ts"
import { STAY } from "../../browser/interface_version.ts"

export type SettingsPageId = SettingsPage

export const settingsPages: Record<SettingsPageId, { name: string; keywords: string[] }> = {
  characters: { name: "Characters", keywords: ["prompt", "avatar", "new character"] },
  models: { name: "Models", keywords: ["favourites", "effort", "temperature"] },
  appearance: { name: "Appearance", keywords: ["theme", "dark", "light", "font", "text size", "notifications", "v3"] },
  keyboard: { name: "Keyboard", keywords: ["shortcuts", "keys", "vim", "enter"] },
  providers: { name: "Providers", keywords: ["api key", "sign in"] },
  usage: { name: "Usage", keywords: ["cost", "spending", "limits", "budget"] },
  devices: { name: "Devices", keywords: ["password", "sign out", "code"] },
  configuration: { name: "Configuration", keywords: ["config", "advanced"] },
  export: { name: "Export and import", keywords: ["backup", "restore"] },
  diagnostics: { name: "Diagnostics", keywords: ["errors", "requests", "health"] },
}

export const settingsPageIds = SETTINGS_PAGES.map(({ id }) => id)

export const pageNamed = (name: string) => settingsPageIds.find((id) => id === name) ?? "characters"

export const settingsInV3 = (page: SettingsPageId) => `/${STAY}#settings/${page}`
