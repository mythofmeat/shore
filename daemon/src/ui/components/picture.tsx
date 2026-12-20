import { useEffect, useEffectEvent, useState } from "react"
import { ChevronLeftIcon, ChevronRightIcon, DownloadIcon, ImageOffIcon } from "lucide-react"
import { PayloadDialog } from "@/components/form-dialog"
import { IconButton } from "@/components/icon-button"
import { AnchorButton } from "@/components/link-button"
import { createDialogHandle, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { fileName, type Picture, type PlacedPicture } from "@/data/pictures"
import { cn } from "@/lib/utils"

const opened = createDialogHandle<{ pictures: Picture[]; at: number }>()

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
        className="max-h-picture player max-w-full rounded-lg"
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
      onClick={() => opened.openWithPayload({ pictures: [picture], at: 0 })}
    >
      <img
        className="max-h-picture max-w-full"
        src={source}
        alt={name}
        loading="lazy"
        onError={() => setBroken(true)}
      />
    </button>
  )
}

export function PictureGrid({ pictures }: { pictures: Picture[] }) {
  return (
    <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {pictures.map(({ name, source, video }, at) => (
        <li key={at}>
          <button
            type="button"
            className="block aspect-square w-full overflow-hidden rounded-md bg-muted outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            aria-label={`Open ${name}`}
            onClick={() => opened.openWithPayload({ pictures, at })}
          >
            {video ? (
              <video className="size-full object-cover" src={source} muted playsInline preload="metadata" />
            ) : (
              <img className="size-full object-cover" src={source} alt="" loading="lazy" />
            )}
          </button>
        </li>
      ))}
    </ul>
  )
}

function Zoomable({ name, source }: { name: string; source: string }) {
  const [larger, setLarger] = useState(false)
  const [fits, setFits] = useState(true)
  return (
    <div className="max-h-dialog scrollbar-thin overflow-auto rounded-md">
      <button
        type="button"
        disabled={!larger}
        className={cn("mx-auto block", larger && (fits ? "cursor-zoom-in" : "cursor-zoom-out"))}
        aria-label={larger ? (fits ? `Show ${name} at full size` : `Fit ${name} to the window`) : name}
        onClick={() => setFits(!fits)}
      >
        <img
          className={fits ? "max-h-dialog max-w-full object-contain" : "max-w-none"}
          src={source}
          alt={name}
          onLoad={({ currentTarget: image }) => {
            if (fits) setLarger(image.naturalWidth > image.clientWidth + 1)
          }}
        />
      </button>
    </div>
  )
}

function Opened({ pictures, at }: { pictures: Picture[]; at: number }) {
  const [shown, setShown] = useState(at)
  const turn = useEffectEvent(({ key, target }: KeyboardEvent) => {
    if (target instanceof HTMLVideoElement) return
    const next = shown + (key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0)
    if (pictures[next] !== undefined) setShown(next)
  })
  useEffect(() => {
    addEventListener("keydown", turn)
    return () => removeEventListener("keydown", turn)
  }, [])

  const picture = pictures[shown]
  if (picture === undefined) return null
  const { name, full, video } = picture
  return (
    <>
      <DialogHeader className="pr-10">
        <DialogTitle className="truncate leading-normal">{name}</DialogTitle>
      </DialogHeader>
      {video ? (
        <video
          key={full}
          className="mx-auto max-h-dialog max-w-full rounded-md object-contain"
          src={full}
          aria-label={name}
          controls
          autoPlay
          loop
          muted
          playsInline
        />
      ) : (
        <Zoomable key={full} name={name} source={full} />
      )}
      <div className="flex items-center gap-1 text-muted-foreground">
        {pictures.length > 1 ? (
          <>
            <IconButton label="Previous picture" disabled={shown === 0} onClick={() => setShown(shown - 1)}>
              <ChevronLeftIcon />
            </IconButton>
            <span className="tabular-nums">
              {shown + 1} of {pictures.length}
            </span>
            <IconButton
              label="Next picture"
              disabled={shown === pictures.length - 1}
              onClick={() => setShown(shown + 1)}
            >
              <ChevronRightIcon />
            </IconButton>
          </>
        ) : null}
        <AnchorButton variant="outline" className="ml-auto" href={full} download={fileName(picture)}>
          <DownloadIcon />
          Download
        </AnchorButton>
      </div>
    </>
  )
}

export function PictureDialog() {
  return (
    <PayloadDialog handle={opened} className="sm:max-w-5xl">
      {({ pictures, at }) => <Opened pictures={pictures} at={at} />}
    </PayloadDialog>
  )
}
