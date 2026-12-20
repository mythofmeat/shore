import { useState } from "react"
import { useParams } from "@tanstack/react-router"
import { Toggles } from "@/components/choice"
import { Fact, Facts } from "@/components/facts"
import { LinkRow } from "@/components/link-row"
import { Loading } from "@/components/loading"
import { Nothing, Page, Rows, Section } from "@/components/page"
import { TextLink } from "@/components/text-link"
import { Button } from "@/components/ui/button"
import { useConfiguration } from "@/data/configuration"
import { useCharacter, useReady } from "@/data/live"
import { modelSettings, useModelSettings, type SettingScope } from "@/data/model-settings"
import { everyModel, modelAbilities, setUsualModel, shortModel, useModels } from "@/data/models"
import { useAction, useOperation } from "@/data/operations"
import { providerName } from "@/data/providers"
import { ModelSetting } from "./model-setting"
import { Star } from "./star"

const EVERYONE = "Everyone"

function Settings({ model }: { model: string }) {
  const character = useCharacter()
  const [chosen, setChosen] = useState<SettingScope>("character")
  const { detail, error } = useModelSettings(model, { saysItself: true })
  const scope = character === "" ? "global" : chosen
  return (
    <Section
      title="Settings"
      actions={
        character === "" ? null : (
          <Toggles
            label="Who these settings are for"
            size="sm"
            value={scope}
            change={setChosen}
            options={[
              { value: "character", label: character },
              { value: "global", label: EVERYONE },
            ]}
          />
        )
      }
    >
      {error ? <p className="text-destructive">{error.message}</p> : null}
      {detail?.model === model ? (
        <Rows>
          {modelSettings(detail, scope, character).map((entry) => (
            <ModelSetting key={`${scope}:${entry.key}`} model={model} entry={entry} scope={scope} />
          ))}
        </Rows>
      ) : null}
    </Section>
  )
}

const tokens = (count: number | null) => (count === null ? null : `${count.toLocaleString()} tokens`)

function Abilities({ provider, id }: { provider: string; id: string }) {
  const listing = useOperation("list_provider_models", { provider, include_hidden: true }, { saysItself: true }).data
  if (listing === undefined) return null
  const { longest, can, cannot } = modelAbilities(listing, id)
  return (
    <>
      <Fact name="Longest reply">{tokens(longest)}</Fact>
      <Fact name="Can">{can}</Fact>
      <Fact name="Can’t">{cannot}</Fact>
    </>
  )
}

function InTheConfiguration({ model }: { model: string }) {
  const { groups } = useConfiguration()
  const group = groups?.find(({ id }) => id === `chat.${model}`)
  return group === undefined ? null : (
    <div className="border-t">
      <LinkRow
        to="/settings/configuration/$group"
        params={{ group: group.id }}
        name="More in the configuration"
        facts="What it starts out with, and where its key comes from"
      />
    </div>
  )
}

function About({ model }: { model: string }) {
  const { data } = useOperation("model_info", { name: model })
  if (data?.qualified_name !== model) return null
  return (
    <Section title="About">
      <Facts>
        <Fact name="Provider">
          <TextLink to="/settings/providers/$provider" params={{ provider: data.provider_key }}>
            {providerName(data.provider_key)}
          </TextLink>
        </Fact>
        <Fact name="Model" code>
          {data.model_id}
        </Fact>
        <Fact name="Remembers up to">{tokens(data.max_context_tokens)}</Fact>
        <Abilities provider={data.provider_key} id={data.model_id} />
        <Fact name="API key from" code>
          {data.api_key_env}
        </Fact>
        <Fact name="Address" code>
          {data.base_url}
        </Fact>
      </Facts>
      <InTheConfiguration model={model} />
    </Section>
  )
}

const parent = (
  <TextLink quiet to="/settings/$page" params={{ page: "models" }}>
    Models
  </TextLink>
)

export function ModelPage() {
  const { model: name } = useParams({ from: "/settings/models/$model" })
  const character = useCharacter()
  const ready = useReady()
  const listing = useModels(true)
  const use = useAction(setUsualModel)
  if (listing === undefined) return <Loading />
  const model = everyModel(listing).find(({ qualified_name: id }) => id === name)
  if (model === undefined) {
    return (
      <Page title="Model not found" parent={parent}>
        <Nothing>No provider here has {name}.</Nothing>
      </Page>
    )
  }
  const usual = listing.character_default === name
  return (
    <Page
      title={shortModel(name)}
      note={usual ? `${character}’s usual model` : undefined}
      parent={parent}
      actions={
        <>
          <Star model={model} />
          {usual || character === "" ? null : (
            <Button size="sm" disabled={!ready || use.isPending} onClick={() => use.mutate(name)}>
              Use for {character}
            </Button>
          )}
        </>
      }
    >
      <Settings key={name} model={name} />
      <About model={name} />
    </Page>
  )
}
