import type { ComponentType } from "react"
import { useParams } from "@tanstack/react-router"
import { AnchorButton } from "@/components/link-button"
import { Page } from "@/components/page"
import { settingsInV3, settingsPages, type SettingsPageId } from "@/data/settings-pages"
import { AppearancePage } from "./appearance"
import { CharactersPage } from "./characters/characters-page"
import { ConfigurationPage } from "./configuration/configuration-page"
import { DevicesPage } from "./devices/devices-page"
import { KeyboardPage } from "./keyboard"
import { ModelsPage } from "./models/models-page"
import { NotificationsPage } from "./notifications"
import { ProvidersPage } from "./providers/providers-page"
import { UsagePage } from "./usage/usage-page"

const pages: Partial<Record<SettingsPageId, ComponentType>> = {
  characters: CharactersPage,
  models: ModelsPage,
  appearance: AppearancePage,
  notifications: NotificationsPage,
  keyboard: KeyboardPage,
  providers: ProvidersPage,
  usage: UsagePage,
  devices: DevicesPage,
  configuration: ConfigurationPage,
}

export function SettingsPage() {
  const { page } = useParams({ from: "/settings/$page" })
  const Content = pages[page]
  if (Content) return <Content />
  return (
    <Page title={settingsPages[page].name}>
      <div className="flex flex-col items-start gap-4">
        <p className="text-muted-foreground">This page is still in v3.</p>
        <AnchorButton variant="outline" href={settingsInV3(page)}>
          Open it there
        </AnchorButton>
      </div>
    </Page>
  )
}
