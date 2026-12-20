import { useState } from "react"
import { DownloadIcon, ImageOffIcon } from "lucide-react"
import { PayloadDialog } from "@/components/form-dialog"
import { LinkButton } from "@/components/link-button"
import { createDialogHandle, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import type { Picture, PlacedPicture } from "@/data/pictures"

const opened = createDialogHandle<Picture>()

function Missing({ name, why }: { name: string; why: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md bg-muted px-2 py-1 font-sans text-sm text-muted-foreground">
      <ImageOffIcon className="size-3.5" />
      {name}: {why}
    </span>
  )
}

export function PictureView({ picture }: { picture: PlacedPicture }) {
  const [broken, setBroken] = useState(false)
  if ("missing" in picture) return <Missing name={picture.name} why={picture.missing} />
  const { name, source, video } = picture
  if (broken) return <Missing name={name} why="can’t be shown" />
  if (video) {
    return (
      <video
        className="max-h-96 max-w-full rounded-lg"
        src={source}
        aria-label={name}
        controls
        autoPlay
        loop
        muted
        playsInline
        onError={() => setBroken(true)}
      />
    )
  }
  return (
    <button
      type="button"
      className="block max-w-full overflow-hidden rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      aria-label={`Open ${name}`}
      onClick={() => opened.openWithPayload(picture)}
    >
      <img className="max-h-96 max-w-full" src={source} alt={name} loading="lazy" onError={() => setBroken(true)} />
    </button>
  )
}

export function PictureDialog() {
  return (
    <PayloadDialog handle={opened} className="sm:max-w-5xl">
      {({ name, full }) => (
        <>
          <DialogHeader className="pr-10">
            <DialogTitle className="truncate leading-normal">{name}</DialogTitle>
          </DialogHeader>
          <img className="mx-auto max-h-dialog max-w-full rounded-md object-contain" src={full} alt={name} />
          <LinkButton variant="outline" className="justify-self-end" href={full} download={name}>
            <DownloadIcon />
            Download
          </LinkButton>
        </>
      )}
    </PayloadDialog>
  )
}
