import { useMemo } from "react"
import { Markdown } from "@/components/markdown"
import { PictureView } from "@/components/picture"
import { placePictures, unplacedPictures } from "@/data/pictures"
import { usePreferences } from "@/data/preferences"
import { blockViews, bodyItems, type BlockView } from "@/data/transcript"
import type { ImageRef, Message } from "@/data/types"
import { Steps } from "./steps"

const noImages: ImageRef[] = []

function Words({
  text,
  images,
  live,
  showPictures,
}: {
  text: string
  images: ImageRef[]
  live: boolean
  showPictures: boolean
}) {
  const placed = useMemo(() => placePictures(text, images, live), [text, images, live])
  const pictures = showPictures ? placed.pictures : placed.pictures.map(({ name }) => ({ name, missing: "hidden" }))
  return <Markdown text={placed.text} pictures={pictures} streaming={live} />
}

export function Body({
  text,
  blocks,
  images = noImages,
  live = false,
}: {
  text: string
  blocks: Message["content_blocks"]
  images?: ImageRef[]
  live?: boolean
}) {
  const { showThinking, showTools, showPictures } = usePreferences()
  const views: BlockView[] = blocks.length === 0 ? [{ kind: "text", key: "text", text }] : blockViews(blocks)
  const shown = views.filter(
    ({ kind }) =>
      kind === "text" ||
      (kind === "thinking" && showThinking) ||
      (kind === "tool" && showTools) ||
      (kind === "image" && showPictures),
  )
  const items = bodyItems(shown)
  const words = views.flatMap((view) => (view.kind === "text" ? [view.text] : []))
  const placed = new Set(words.flatMap((each) => [...placePictures(each, images, live).placed]))

  return (
    <>
      {items.map((item, index) => {
        const latest = live && index === items.length - 1
        if (item.kind === "activity") return <Steps key={item.key} steps={item.steps} live={latest} />
        if (item.kind === "text") {
          return <Words key={item.key} text={item.text} images={images} live={latest} showPictures={showPictures} />
        }
        return (
          <PictureView
            key={item.key}
            picture={{ name: "Picture", video: false, source: item.source, full: item.source }}
          />
        )
      })}
      {showPictures
        ? unplacedPictures(images, placed).map((picture) => <PictureView key={picture.full} picture={picture} />)
        : null}
    </>
  )
}
