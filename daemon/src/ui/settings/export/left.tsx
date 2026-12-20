import { XIcon } from "lucide-react"
import { IconButton } from "@/components/icon-button"
import { Section } from "@/components/page"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { importArchive, removeArchive, saveArchive, useLeftArchives } from "@/data/archives"
import { useAction } from "@/data/operations"
import type { WebArchiveInfo } from "@/data/types"
import { fileSize } from "@/data/words"
import { time } from "@/lib/dates"

function state({ phase, downloadable, bytes, expires_at, error }: WebArchiveInfo) {
  const until = `${fileSize(bytes)} · kept until ${time(new Date(expires_at).toISOString())}`
  switch (phase) {
    case "uploading":
      return "Uploading…"
    case "exporting":
      return "Being prepared…"
    case "importing":
      return "Being imported…"
    case "ready":
      return downloadable ? until : `Not imported yet · ${until}`
    case "imported":
      return "Imported"
    case "failed":
      return error ?? "It didn’t work"
    case "uncertain":
      return "It isn’t known whether the import worked. Look for the character before you try again."
  }
}

function Left({ archive }: { archive: WebArchiveInfo }) {
  const { phase, downloadable, filename } = archive
  const save = useAction(() => saveArchive(archive))
  const bring = useAction(async () => {
    toast.add({ title: `Imported ${await importArchive(archive)}` })
  })
  const remove = useAction(() => removeArchive(archive))
  const working = save.isPending || bring.isPending || remove.isPending
  const busy = phase === "uploading" || phase === "exporting" || phase === "importing"
  return (
    <li className="flex items-center gap-3 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="truncate">{filename}</p>
        <p className="text-sm text-pretty text-muted-foreground">{state(archive)}</p>
      </div>
      {busy ? <Spinner /> : null}
      {phase === "ready" ? (
        <Button
          variant="outline"
          size="sm"
          disabled={working}
          onClick={() => (downloadable ? save.mutate() : bring.mutate())}
        >
          {downloadable ? "Download" : "Import"}
        </Button>
      ) : null}
      {busy ? null : (
        <IconButton label={`Remove ${filename}`} disabled={working} onClick={() => remove.mutate()}>
          <XIcon />
        </IconButton>
      )}
    </li>
  )
}

export function LeftArchives() {
  const { archives, error } = useLeftArchives()
  if (error) return <p className="text-destructive">{error.message}</p>
  if (archives.length === 0) return null
  return (
    <Section title="Not finished">
      <ul className="divide-y">
        {archives.map((archive) => (
          <Left key={archive.id} archive={archive} />
        ))}
      </ul>
    </Section>
  )
}
