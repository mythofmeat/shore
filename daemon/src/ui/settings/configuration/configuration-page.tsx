import { useState } from "react"
import { useNavigate, useSearch } from "@tanstack/react-router"
import { RefreshCwIcon } from "lucide-react"
import { Fact, Facts } from "@/components/facts"
import { Few } from "@/components/few"
import { Filter } from "@/components/filter"
import { DialogForm, PayloadDialog } from "@/components/form-dialog"
import { LinkRow } from "@/components/link-row"
import { Loading } from "@/components/loading"
import { Nothing, Page, Rows, Section } from "@/components/page"
import { Button } from "@/components/ui/button"
import { createDialogHandle } from "@/components/ui/dialog"
import { toast } from "@/components/ui/toast"
import {
  reloadConfig,
  settingsMatching,
  useConfigCheck,
  useConfigPreview,
  useConfiguration,
  useOwnConfiguration,
  type ConfigGroup,
} from "@/data/configuration"
import { useReady } from "@/data/live"
import { many } from "@/data/words"
import { ConfigSetting } from "./config-setting"

const FEW_WARNINGS = 3

const reloading = createDialogHandle<object>()

function Warnings({ warnings }: { warnings: string[] }) {
  if (warnings.length === 0) return null
  return (
    <Section title="Needs attention">
      <Few items={warnings} most={FEW_WARNINGS} more={(rest) => many(rest, "more", "more")}>
        {(warning) => (
          <p key={warning} className="py-1 text-pretty wrap-anywhere">
            {warning}
          </p>
        )}
      </Few>
    </Section>
  )
}

function Groups({ groups, kind, title }: { groups: ConfigGroup[]; kind: ConfigGroup["kind"]; title: string }) {
  const own = groups.filter((group) => group.kind === kind)
  if (own.length === 0) return null
  return (
    <Section title={title}>
      <div>
        {own.map(({ id, name, about }) => (
          <LinkRow
            key={id}
            to="/settings/configuration/$group"
            params={{ group: id }}
            name={name}
            facts={kind === "shore" ? about : undefined}
            when={kind === "shore" ? undefined : about}
          />
        ))}
      </div>
    </Section>
  )
}

function Found({ groups, query }: { groups: ConfigGroup[]; query: string }) {
  const found = settingsMatching(groups, query)
  if (found.length === 0) return <Nothing>No setting matches “{query.trim()}”.</Nothing>
  return found.map(({ id, name, settings }) => (
    <Section key={id} title={name}>
      <Rows>
        {settings.map((entry) => (
          <ConfigSetting key={entry.key} entry={entry} whole />
        ))}
      </Rows>
    </Section>
  ))
}

function Reload({ close }: { close: () => void }) {
  const { data, error } = useConfigPreview()
  const restart = data?.restart_required ?? []
  return (
    <DialogForm
      title="Read the configuration again?"
      description="For changes you made in the file itself."
      action="Read it again"
      disabled={data === undefined || error !== null}
      close={close}
      submit={async () => {
        await reloadConfig()
        toast.add({ title: "Read the configuration again" })
      }}
    >
      {error ? <p className="text-destructive">{error.message}</p> : null}
      {data === undefined ? null : <code className="font-mono text-xs wrap-anywhere">{data.config_path}</code>}
      {restart.length === 0 ? null : (
        <p>
          What changed under <code className="font-mono text-xs">{restart.join(", ")}</code> applies once Shore
          restarts.
        </p>
      )}
    </DialogForm>
  )
}

export function ConfigurationPage() {
  const { find = "" } = useSearch({ from: "/settings/$page" })
  const ready = useReady()
  const { groups, error } = useConfiguration()
  const check = useConfigCheck()
  const note = useOwnConfiguration()
  const navigate = useNavigate()
  const [query, setQuery] = useState(find)
  const [picked, setPicked] = useState(find)
  if (picked !== find) {
    setPicked(find)
    if (find !== "") setQuery(find)
  }
  const filter = (text: string) => {
    setQuery(text)
    if (find !== "") void navigate({ to: ".", search: {}, replace: true })
  }
  return (
    <Page
      title="Configuration"
      note={note}
      actions={
        <Button variant="outline" size="sm" disabled={!ready} onClick={() => reloading.openWithPayload({})}>
          <RefreshCwIcon />
          Read the file again
        </Button>
      }
    >
      {error ? <p className="text-destructive">{error.message}</p> : null}
      {groups === undefined && !error ? <Loading /> : null}
      {groups === undefined ? null : (
        <>
          <Filter label="Filter settings" value={query} change={filter} />
          {query.trim() === "" ? (
            <>
              <Warnings warnings={check?.warnings ?? []} />
              <Groups groups={groups} kind="shore" title="Shore" />
              <Groups groups={groups} kind="provider" title="Providers" />
              <Groups groups={groups} kind="model" title="Models" />
              {check === undefined ? null : (
                <Section title="Folders">
                  <Facts>
                    <Fact name="Configuration" code>
                      {check.config_dir}
                    </Fact>
                    <Fact name="Threads and memory" code>
                      {check.data_dir}
                    </Fact>
                    <Fact name="Cache" code>
                      {check.cache_dir}
                    </Fact>
                  </Facts>
                  <p className="text-sm text-pretty text-muted-foreground">
                    Spending limits, MCP servers and the parts of the prompt can only be changed in the file.
                  </p>
                </Section>
              )}
            </>
          ) : (
            <Found groups={groups} query={query} />
          )}
        </>
      )}
      <PayloadDialog handle={reloading}>{(_, close) => <Reload close={close} />}</PayloadDialog>
    </Page>
  )
}
