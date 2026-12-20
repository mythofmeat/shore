import { useId } from "react"
import { useParams } from "@tanstack/react-router"
import { PlusIcon, RefreshCwIcon } from "lucide-react"
import { Choice } from "@/components/choice"
import { Code } from "@/components/facts"
import { LinkRow } from "@/components/link-row"
import { Loading } from "@/components/loading"
import { Options } from "@/components/options"
import { Nothing, Page, Rows, Section } from "@/components/page"
import { TextLink } from "@/components/text-link"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { ValueInput } from "@/components/value-input"
import { useReady } from "@/data/live"
import { useAction } from "@/data/operations"
import {
  choiceWords,
  providerName,
  signsInItself,
  updateProvider,
  usePresets,
  useProviderModels,
  useProviders,
  usesLogins,
} from "@/data/providers"
import type { ProviderStatus } from "@/data/types"
import { lines, many } from "@/data/words"
import { useDates } from "@/hooks/use-dates"
import { Setting, SwitchSetting } from "../setting"
import { useFetchModels, useTurn } from "./actions"
import { asks } from "./asks"
import { Credential } from "./credential"
import { ProviderMenu } from "./menu"

function Credentials({ provider }: { provider: ProviderStatus }) {
  const logins = usesLogins(provider)
  const choice = choiceWords(provider)
  if (provider.no_auth && !signsInItself(provider)) return null
  return (
    <Section title={logins ? "Logins" : "Keys"}>
      {provider.credentials.length === 0 ? (
        <Nothing>{logins ? "Nobody is signed in yet." : "There’s no key yet."}</Nothing>
      ) : null}
      <div>
        {provider.credentials.map((credential) => (
          <Credential key={credential.name} provider={provider} credential={credential} />
        ))}
      </div>
      {choice === undefined ? null : (
        <p className="pt-1 text-sm text-muted-foreground">
          {[choice, provider.selection_detail].filter(Boolean).join(" ")}
        </p>
      )}
    </Section>
  )
}

function Models({ provider }: { provider: ProviderStatus }) {
  const ready = useReady()
  const count = useProviderModels(provider.name)
  const fetch = useFetchModels()
  const { when } = useDates()
  const { cache, discovery_enabled: finds } = provider
  return (
    <Section
      title="Models"
      actions={
        finds ? (
          <Button
            variant="ghost"
            size="sm"
            className="font-normal text-muted-foreground"
            disabled={!ready || fetch.isPending}
            onClick={() => fetch.mutate(provider)}
          >
            {fetch.isPending ? <Spinner /> : <RefreshCwIcon />}
            Fetch again
          </Button>
        ) : null
      }
    >
      <div>
        <LinkRow
          to="/settings/$page"
          params={{ page: "models" }}
          search={{ provider: provider.name }}
          name={count === undefined ? "None yet" : many(count, "model")}
          facts={cache.hidden === 0 ? undefined : `${cache.hidden} more left out`}
          when={cache.fetched_at === null ? undefined : `Fetched ${when(cache.fetched_at)}`}
        />
      </div>
    </Section>
  )
}

function ProviderSettings({ provider }: { provider: ProviderStatus }) {
  const id = useId()
  const ready = useReady()
  const sdks = usePresets()?.sdks ?? [provider.sdk]
  const save = useAction((changes: Parameters<typeof updateProvider>[1]) => updateProvider(provider, changes))
  return (
    <Section title="Settings">
      <Rows>
        <SwitchSetting
          name="Find its models"
          note="Ask the provider which models it has. Otherwise only those in the configuration are offered."
          on={provider.discovery_enabled}
          change={(discover) => save.mutate({ discover })}
        />
        <Setting
          id={`${id}-leave`}
          name="Leave out"
          note="One pattern a line, like *-preview. A ! in front brings one back."
          wide
        >
          <ValueInput
            id={`${id}-leave`}
            className="w-full sm:w-60"
            multiline
            disabled={!ready}
            value={provider.ignore_models.join("\n")}
            save={(text) => updateProvider(provider, { ignore_models: lines(text) })}
          />
        </Setting>
        <SwitchSetting
          name="Paid by subscription"
          note="What it’s used for doesn’t count as spending."
          on={provider.subscription}
          change={(subscription) => save.mutate({ subscription })}
        />
        <Setting id={`${id}-sdk`} name="Protocol" note="How Shore talks to it." wide>
          <Choice
            id={`${id}-sdk`}
            className="w-full sm:w-60"
            value={provider.sdk}
            disabled={!ready || save.isPending}
            change={(sdk) => save.mutate({ sdk })}
            options={sdks.map((sdk) => ({ value: sdk, label: sdk }))}
          />
        </Setting>
        <Setting id={`${id}-address`} name="Address" note="Empty means the usual one." wide>
          <ValueInput
            id={`${id}-address`}
            className="w-full sm:w-60"
            disabled={!ready}
            value={provider.base_url ?? ""}
            save={(text) => updateProvider(provider, { base_url: text === "" ? null : text })}
          />
        </Setting>
      </Rows>
      <div className="border-t">
        <LinkRow
          to="/settings/configuration/$group"
          params={{ group: `providers.${provider.name}` }}
          name="More in the configuration"
          facts="What its models start out with, and where its key comes from"
        />
      </div>
    </Section>
  )
}

function MainButton({ provider }: { provider: ProviderStatus }) {
  const ready = useReady()
  const turn = useTurn(provider)
  if (!provider.enabled) {
    return (
      <Button size="sm" disabled={!ready || turn.isPending} onClick={() => turn.mutate(true)}>
        Turn on
      </Button>
    )
  }
  if (signsInItself(provider) ? provider.credentials.length > 0 : provider.no_auth) return null
  const logins = usesLogins(provider)
  return (
    <Button
      size="sm"
      disabled={!ready}
      onClick={() => (logins ? asks.signIn.openWithPayload({ provider }) : asks.addKey.openWithPayload(provider))}
    >
      <PlusIcon />
      {logins ? "Add a login" : "Add a key"}
    </Button>
  )
}

const parent = (
  <TextLink quiet to="/settings/$page" params={{ page: "providers" }}>
    Providers
  </TextLink>
)

export function ProviderPage() {
  const { provider: wanted } = useParams({ from: "/settings/providers/$provider" })
  const { data, error } = useProviders()
  if (data === undefined) {
    return error ? (
      <Page title={providerName(wanted)} parent={parent}>
        <p className="text-destructive">{error.message}</p>
      </Page>
    ) : (
      <Loading />
    )
  }
  const provider = data.providers.find(({ name }) => name === wanted)
  if (provider === undefined) {
    return (
      <Page title="Provider not found" parent={parent}>
        <Nothing>{providerName(wanted)} isn’t connected.</Nothing>
      </Page>
    )
  }
  const name = providerName(wanted)
  return (
    <Page
      title={name}
      note={name.toLowerCase() === wanted ? undefined : <Code>{wanted}</Code>}
      parent={parent}
      actions={
        <>
          <MainButton provider={provider} />
          <Options name={name} menu={<ProviderMenu provider={provider} />} />
        </>
      }
    >
      {provider.enabled ? (
        <>
          <Credentials provider={provider} />
          <Models provider={provider} />
        </>
      ) : (
        <Nothing>It’s turned off, so none of its models are used.</Nothing>
      )}
      <ProviderSettings key={wanted} provider={provider} />
    </Page>
  )
}
