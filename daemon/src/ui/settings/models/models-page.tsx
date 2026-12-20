import { useState } from "react"
import { useSearch } from "@tanstack/react-router"
import { CharacterPicker } from "@/components/character-picker"
import { Few } from "@/components/few"
import { Filter } from "@/components/filter"
import { LinkButton } from "@/components/link-button"
import { LinkRow } from "@/components/link-row"
import { Loading } from "@/components/loading"
import { ModelPicker } from "@/components/model-picker"
import { Nothing, Page, Section } from "@/components/page"
import { Button } from "@/components/ui/button"
import { useCharacter } from "@/data/live"
import { modelGroups, shortModel, useModels, useUsualModel } from "@/data/models"
import { providerName } from "@/data/providers"
import type { ModelSummary } from "@/data/types"
import { many, matching } from "@/data/words"
import { Setting } from "../setting"
import { Star, StarMark } from "./star"

const A_FEW = 12

function UsualModel({ character }: { character: string }) {
  const choice = useUsualModel()
  const [open, setOpen] = useState(false)
  return (
    <Section title="For new threads" actions={<CharacterPicker />}>
      <Setting name={`${character}’s usual model`} note="A project or a thread can have its own." wide>
        <ModelPicker choice={choice} open={open} setOpen={setOpen} variant="outline" className="max-w-full" />
      </Setting>
    </Section>
  )
}

function ModelRow({ model, usual }: { model: ModelSummary; usual: string | undefined }) {
  const { qualified_name: id, favorite, hidden } = model
  return (
    <LinkRow
      to="/settings/models/$model"
      params={{ model: id }}
      name={shortModel(id)}
      quiet={hidden}
      when={usual}
      mark={favorite ? <StarMark on /> : undefined}
      action={<Star model={model} />}
    />
  )
}

export function ModelsPage() {
  const character = useCharacter()
  const { provider } = useSearch({ from: "/settings/$page" })
  const [query, setQuery] = useState("")
  const [hidden, setHidden] = useState(false)
  const listing = useModels(hidden)
  const matches = matching(query)
  const filtering = query.trim() !== ""
  const groups = (listing ? modelGroups(listing, provider) : [])
    .map(({ name, models }) => ({
      name,
      models: models.filter(({ qualified_name: id, name: title }) => matches(id, title)),
    }))
    .filter(({ models }) => models.length > 0)

  return (
    <Page title="Models">
      {provider === undefined ? (
        character === "" ? null : (
          <UsualModel character={character} />
        )
      ) : (
        <p className="flex items-center justify-between gap-2 text-muted-foreground">
          Only from {providerName(provider)}
          <LinkButton variant="ghost" size="sm" to="/settings/$page" params={{ page: "models" }}>
            Show them all
          </LinkButton>
        </p>
      )}
      {listing === undefined ? (
        <Loading />
      ) : (
        <>
          <Filter label="Filter models" value={query} change={setQuery} />
          {groups.length > 0 ? null : (
            <Nothing>{filtering ? "No model matches that." : "Connect a provider to get models."}</Nothing>
          )}
          {groups.map(({ name, models }) => (
            <Section key={name} title={providerName(name)}>
              <Few
                items={models}
                most={A_FEW}
                every={filtering || provider !== undefined}
                more={(rest) => `Show ${many(rest, "more model")}`}
              >
                {(model) => (
                  <ModelRow
                    key={model.qualified_name}
                    model={model}
                    usual={model.qualified_name === listing.character_default ? `${character}’s usual` : undefined}
                  />
                )}
              </Few>
            </Section>
          ))}
          {listing.hidden_count === 0 ? null : (
            <Button
              variant="ghost"
              size="sm"
              className="self-start font-normal text-muted-foreground"
              onClick={() => setHidden(!hidden)}
            >
              {hidden ? "Leave out hidden models" : `Show ${many(listing.hidden_count, "hidden model")}`}
            </Button>
          )}
        </>
      )}
    </Page>
  )
}
