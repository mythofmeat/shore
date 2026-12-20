import type { ComponentType } from "react"
import { useParams } from "@tanstack/react-router"
import { LinkButton } from "@/components/link-button"
import { Page } from "@/components/page"
import { settingsInV3, settingsPages, type SettingsPageId } from "@/data/settings-pages"
import { AppearancePage } from "./appearance"
import { KeyboardPage } from "./keyboard"

const pages: Partial<Record<SettingsPageId, ComponentType>> = {
  appearance: AppearancePage,
  keyboard: KeyboardPage,
}

export function SettingsPage() {
  const { page } = useParams({ from: "/settings/$page" })
  const Content = pages[page]
  if (Content) return <Content />
  return (
    <Page title={settingsPages[page].name}>
      <div className="flex flex-col items-start gap-4">
        <p className="text-muted-foreground">This page is still in v3.</p>
        <LinkButton variant="outline" href={settingsInV3(page)}>
          Open it there
        </LinkButton>
      </div>
    </Page>
  )
}
