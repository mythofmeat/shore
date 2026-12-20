import { PlusIcon, RefreshCwIcon } from "lucide-react"
import { IconButton } from "@/components/icon-button"
import { LinkRow } from "@/components/link-row"
import { Loading } from "@/components/loading"
import { Nothing, Page, Section } from "@/components/page"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { useReady } from "@/data/live"
import { providerName, providerStanding, useProviderModels, useProviders } from "@/data/providers"
import type { ProviderStatus } from "@/data/types"
import { many } from "@/data/words"
import { useFetchEveryModel } from "./actions"
import { asks } from "./asks"
import { ProviderMenu } from "./menu"
import { Standing } from "./standing"

function ProviderRow({ provider }: { provider: ProviderStatus }) {
  const models = useProviderModels(provider.name)
  const name = providerName(provider.name)
  return (
    <LinkRow
      to="/settings/providers/$provider"
      params={{ provider: provider.name }}
      name={name}
      quiet={!provider.enabled}
      facts={provider.enabled && models !== undefined ? many(models, "model") : undefined}
      when={provider.enabled ? <Standing {...providerStanding(provider)} /> : undefined}
      menu={<ProviderMenu provider={provider} />}
    />
  )
}

export function ProvidersPage() {
  const ready = useReady()
  const { data, error } = useProviders()
  const fetch = useFetchEveryModel()
  const every = data?.providers ?? []
  const on = every.filter(({ enabled }) => enabled)
  const groups = [
    { title: "Needs attention", providers: on.filter((each) => !providerStanding(each).ready) },
    { title: "Connected", providers: on.filter((each) => providerStanding(each).ready) },
    { title: "Turned off", providers: every.filter(({ enabled }) => !enabled) },
  ].filter(({ providers }) => providers.length > 0)

  return (
    <Page
      title="Providers"
      note="Where Shore gets its models from."
      actions={
        <>
          {on.some(({ discovery_enabled: finds }) => finds) ? (
            <IconButton
              label="Fetch everyone’s models again"
              className="text-muted-foreground"
              disabled={!ready || fetch.isPending}
              onClick={() => fetch.mutate(undefined)}
            >
              {fetch.isPending ? <Spinner /> : <RefreshCwIcon />}
            </IconButton>
          ) : null}
          <Button size="sm" disabled={!ready} onClick={() => asks.add.openWithPayload({})}>
            <PlusIcon />
            Add a provider
          </Button>
        </>
      }
    >
      {error ? <p className="text-destructive">{error.message}</p> : null}
      {data === undefined && !error ? <Loading /> : null}
      {data !== undefined && every.length === 0 ? (
        <Nothing>None yet. Characters need one to think with.</Nothing>
      ) : null}
      {groups.map(({ title, providers }) => (
        <Section key={title} title={title}>
          <div>
            {providers.map((provider) => (
              <ProviderRow key={provider.name} provider={provider} />
            ))}
          </div>
        </Section>
      ))}
    </Page>
  )
}
