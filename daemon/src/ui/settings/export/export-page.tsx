import { useRef, useState } from "react"
import { DownloadIcon, HardDriveIcon, UploadIcon } from "lucide-react"
import { PayloadDialog } from "@/components/form-dialog"
import { Nothing, Page, Rows } from "@/components/page"
import { Portrait } from "@/components/portrait"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { exportCharacter, importArchive, uploadArchive } from "@/data/archives"
import { useLive, useReady } from "@/data/live"
import { useAction } from "@/data/operations"
import type { CharacterInfo } from "@/data/types"
import { LeftArchives } from "./left"
import { asks, ImportThere, SaveThere } from "./paths"

function Import({ disabled }: { disabled: boolean }) {
  const files = useRef<HTMLInputElement>(null)
  const [upload, setUpload] = useState<AbortController>()
  const bring = useAction(async (file: File) => {
    const controller = new AbortController()
    setUpload(controller)
    try {
      const uploaded = await uploadArchive(file, controller.signal)
      setUpload(undefined)
      toast.add({ title: `Imported ${await importArchive(uploaded)}` })
    } catch (error) {
      if (!controller.signal.aborted) throw error
    } finally {
      setUpload(undefined)
    }
  })
  if (bring.isPending) {
    return (
      <Button variant="outline" size="sm" disabled={upload === undefined} onClick={() => upload?.abort()}>
        <Spinner />
        {upload === undefined ? "Importing…" : "Cancel the upload"}
      </Button>
    )
  }
  return (
    <>
      <input
        ref={files}
        type="file"
        hidden
        aria-label="A character’s file"
        accept=".tar,.tar.gz,.tgz,application/x-tar,application/gzip"
        onChange={({ target }) => {
          const file = target.files?.[0]
          target.value = ""
          if (file !== undefined) bring.mutate(file)
        }}
      />
      <DropdownMenu>
        <DropdownMenuTrigger disabled={disabled} render={<Button size="sm" />}>
          <UploadIcon />
          Import
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto">
          <DropdownMenuItem onClick={() => files.current?.click()}>
            <UploadIcon />
            From this device…
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => asks.importThere.openWithPayload({})}>
            <HardDriveIcon />
            From the machine Shore runs on…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}

function Export({
  character,
  save,
  disabled,
}: {
  character: CharacterInfo
  save: { isPending: boolean; variables: string | undefined; mutate: (name: string) => void }
  disabled: boolean
}) {
  const { name } = character
  const preparing = save.isPending && save.variables === name
  return (
    <div className="flex items-center gap-3 py-2">
      <Portrait character={character} className="size-9" />
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <DropdownMenu>
        <DropdownMenuTrigger
          disabled={disabled || save.isPending}
          aria-label={preparing ? `Preparing ${name}` : `Export ${name}`}
          render={<Button variant="outline" size="sm" />}
        >
          {preparing ? (
            <>
              <Spinner />
              Preparing…
            </>
          ) : (
            "Export"
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto">
          <DropdownMenuItem onClick={() => save.mutate(name)}>
            <DownloadIcon />
            Download
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => asks.saveThere.openWithPayload({ character: name })}>
            <HardDriveIcon />
            To the machine Shore runs on…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

export function ExportPage() {
  const ready = useReady()
  const characters = useLive((live) => live.characters)
  const save = useAction(exportCharacter)
  return (
    <Page
      title="Export and import"
      note="A character’s file holds their settings, workspace, threads, pictures and usage. Import it into another Shore to move them there."
      actions={<Import disabled={!ready} />}
    >
      {characters.length === 0 ? <Nothing>Nobody is here to export yet.</Nothing> : null}
      <Rows>
        {characters.map((character) => (
          <Export key={character.name} character={character} save={save} disabled={!ready} />
        ))}
      </Rows>
      <LeftArchives />
      <PayloadDialog handle={asks.saveThere}>
        {({ character }, close) => <SaveThere character={character} close={close} />}
      </PayloadDialog>
      <PayloadDialog handle={asks.importThere}>{(_, close) => <ImportThere close={close} />}</PayloadDialog>
    </Page>
  )
}
