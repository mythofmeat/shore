import { useParams } from "@tanstack/react-router"
import { Fact, Facts } from "@/components/facts"
import { Loading } from "@/components/loading"
import { Nothing, Page, Rows, Section } from "@/components/page"
import { TextLink } from "@/components/text-link"
import { partsOf, useConfiguration, useOwnConfiguration, useTools, type ConfigGroup } from "@/data/configuration"
import { useCharacter } from "@/data/live"
import { listed } from "@/data/words"
import { ConfigSetting } from "./config-setting"

const TOOLS = "tools"

function ToolsInUse() {
  const character = useCharacter()
  const tools = useTools()
  if (tools === undefined) return null
  const has = tools.tools.flatMap(({ tool, main }) => (main ? [tool] : []))
  return (
    <Section title={character === "" ? "In use" : `What ${character} has`}>
      <Facts>
        <Fact name="Built in" code>
          {has.length === 0 ? "None" : listed(has)}
        </Fact>
        <Fact name="From MCP servers" code>
          {tools.mcp.join(", ")}
        </Fact>
      </Facts>
      {tools.warnings.map((warning) => (
        <p key={warning} className="text-sm text-destructive">
          {warning}
        </p>
      ))}
    </Section>
  )
}

function Settings({ settings }: Pick<ConfigGroup, "settings">) {
  return partsOf(settings).map(({ part, name, settings: own }) => {
    const rows = (
      <Rows key={part}>
        {own.map((entry) => (
          <ConfigSetting key={entry.key} entry={entry} />
        ))}
      </Rows>
    )
    return name === "" ? (
      rows
    ) : (
      <Section key={part} title={name}>
        {rows}
      </Section>
    )
  })
}

const parent = (
  <TextLink quiet to="/settings/$page" params={{ page: "configuration" }}>
    Configuration
  </TextLink>
)

export function ConfigGroupPage() {
  const { group: wanted } = useParams({ from: "/settings/configuration/$group" })
  const { groups, error } = useConfiguration()
  const own = useOwnConfiguration()
  if (groups === undefined) {
    return error ? (
      <Page title="Configuration" parent={parent}>
        <p className="text-destructive">{error.message}</p>
      </Page>
    ) : (
      <Loading />
    )
  }
  const group = groups.find(({ id }) => id === wanted)
  if (group === undefined) {
    return (
      <Page title="Settings not found" parent={parent}>
        <Nothing>There’s nothing to set under {wanted}.</Nothing>
      </Page>
    )
  }
  const restart = group.settings.every((setting) => setting.restart) ? "These apply once Shore restarts." : ""
  return (
    <Page title={group.name} parent={parent} note={[restart, own].filter(Boolean).join(" ")}>
      <Settings key={group.id} settings={group.settings} />
      {group.id === TOOLS ? <ToolsInUse /> : null}
    </Page>
  )
}
