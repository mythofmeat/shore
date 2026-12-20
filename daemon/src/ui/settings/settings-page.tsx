import type { ComponentType } from "react"
import { useParams } from "@tanstack/react-router"
import type { SettingsPageId } from "@/data/settings-pages"
import { AppearancePage } from "./appearance"
import { CharactersPage } from "./characters/characters-page"
import { ConfigurationPage } from "./configuration/configuration-page"
import { DevicesPage } from "./devices/devices-page"
import { DiagnosticsPage } from "./diagnostics/diagnostics-page"
import { ExportPage } from "./export/export-page"
import { KeyboardPage } from "./keyboard"
import { ModelsPage } from "./models/models-page"
import { NotificationsPage } from "./notifications"
import { ProvidersPage } from "./providers/providers-page"
import { UsagePage } from "./usage/usage-page"

const pages: Record<SettingsPageId, ComponentType> = {
  characters: CharactersPage,
  models: ModelsPage,
  appearance: AppearancePage,
  notifications: NotificationsPage,
  keyboard: KeyboardPage,
  providers: ProvidersPage,
  usage: UsagePage,
  devices: DevicesPage,
  configuration: ConfigurationPage,
  export: ExportPage,
  diagnostics: DiagnosticsPage,
}

export function SettingsPage() {
  const { page } = useParams({ from: "/settings/$page" })
  const Content = pages[page]
  return <Content />
}
