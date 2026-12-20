import { useId } from "react"
import { useParams } from "@tanstack/react-router"
import { Fact, Facts } from "@/components/facts"
import { LinkButton } from "@/components/link-button"
import { Loading } from "@/components/loading"
import { Options } from "@/components/options"
import { Nothing, Page, Section } from "@/components/page"
import { Portrait } from "@/components/portrait"
import { TextLink } from "@/components/text-link"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { forgetPrompt, savePrompt, useUnsavedPrompts } from "@/data/characters"
import { useLive, useReady } from "@/data/live"
import { useAction, useOperation } from "@/data/operations"
import { CharacterMenu } from "./menu"

function Prompt({ name }: { name: string }) {
  const id = useId()
  const ready = useReady()
  const { data, error } = useOperation("character_prompt", { name }, { saysItself: true })
  const unsaved = useUnsavedPrompts((prompts) => prompts[name])
  const save = useAction((content: string) => savePrompt(name, content))
  const saved = data?.character === name ? data : undefined
  const changed = unsaved !== undefined && unsaved !== saved?.content
  return (
    <Section title={`Who ${name} is`}>
      {error ? <p className="text-destructive">{error.message}</p> : null}
      <Textarea
        id={id}
        aria-label={`Who ${name} is`}
        className="max-h-dialog min-h-40 scrollbar-thin leading-relaxed md:text-base"
        disabled={saved === undefined}
        value={unsaved ?? saved?.content ?? ""}
        onChange={(event) => useUnsavedPrompts.setState({ [name]: event.target.value })}
      />
      <div className="flex min-h-8 items-center justify-between gap-2 pt-1">
        <p className="text-sm text-muted-foreground">{saved === undefined ? "" : `Kept in ${saved.file}`}</p>
        {changed ? (
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" onClick={() => forgetPrompt(name)}>
              Discard
            </Button>
            <Button size="sm" disabled={!ready || save.isPending} onClick={() => save.mutate(unsaved)}>
              Save
            </Button>
          </div>
        ) : null}
      </div>
    </Section>
  )
}

function Files({ name }: { name: string }) {
  const { data } = useOperation("character_info", { name })
  if (data?.name !== name) return null
  return (
    <Section title="Files">
      <Facts>
        <Fact name="Workspace" code>
          {data.workspace_dir}
        </Fact>
        <Fact name="Configuration" code={data.has_config_override}>
          {data.has_config_override ? data.config_dir : "The same as everyone’s"}
        </Fact>
        <Fact name="Threads and memory" code={data.has_data}>
          {data.has_data ? data.data_dir : "Nothing yet"}
        </Fact>
        <Fact name="Read with every message" code>
          {data.prompt_files.join(", ")}
        </Fact>
        <Fact name="Changes waiting for the reply to end" code>
          {data.pending_deferred_edits.join(", ")}
        </Fact>
      </Facts>
    </Section>
  )
}

const parent = (
  <TextLink quiet to="/settings/$page" params={{ page: "characters" }}>
    Characters
  </TextLink>
)

export function CharacterPage() {
  const { character: name } = useParams({ from: "/settings/characters/$character" })
  const { character, loaded } = useLive((live) => ({
    character: live.characters.find((each) => each.name === name),
    loaded: live.characters.length > 0,
  }))
  if (character === undefined) {
    if (!loaded) return <Loading />
    return (
      <Page title="Character not found" parent={parent}>
        <Nothing>Nobody here is called {name}.</Nothing>
      </Page>
    )
  }
  return (
    <Page
      title={name}
      icon={<Portrait character={character} className="size-9" />}
      parent={parent}
      actions={
        <>
          <LinkButton size="sm" to="/c/$character" params={{ character: name }}>
            Open threads
          </LinkButton>
          <Options name={name} menu={<CharacterMenu name={name} on="page" />} />
        </>
      }
    >
      <Prompt key={name} name={name} />
      <Files name={name} />
    </Page>
  )
}
