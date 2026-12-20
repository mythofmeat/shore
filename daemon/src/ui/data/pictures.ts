import { conversationImages, imageFilename, mediaSource, pictureUrl, type LiveImage } from "../../browser/media.ts"
import { embedName, embedsIn, isVideoFile, sentFor } from "../../engine/embeds.ts"
import { useLive } from "./live"
import type { ImageRef } from "./types"

export const fileName = ({ name, full }: Picture) => imageFilename(name, full)

export interface Picture {
  name: string
  video: boolean
  source: string
  full: string
}

export type PlacedPicture = Picture | { name: string; missing: string }

const nameOf = ({ caption, name, path }: ImageRef) => caption ?? name ?? path.split(/[\\/]/).at(-1) ?? "Picture"

const isSent = ({ embed, path, problem }: ImageRef) => typeof embed === "string" && path !== "" && !problem

function sentPicture(image: ImageRef): Picture {
  const full = pictureUrl(image.path)
  const video = isVideoFile(image.path)
  return { name: nameOf(image), video, source: video ? full : (mediaSource(image.data) ?? full), full }
}

function shownPicture(image: ImageRef): Picture[] {
  const source = mediaSource(image.data)
  return source === undefined ? [] : [{ name: nameOf(image), video: false, source, full: source }]
}

export const livePictures = (images: LiveImage[]) =>
  images.flatMap((image) => shownPicture({ ...image, data: image.previewData ?? image.data ?? null }))

export const toolPictures = (sources: string[], tool: string): Picture[] =>
  sources.map((source, index) => ({ name: `${tool}, picture ${index + 1}`, video: false, source, full: source }))

export const attachedPictures = (images: ImageRef[]) =>
  images.filter(({ file, embed }) => file !== true && typeof embed !== "string").flatMap(shownPicture)

export const attachedFiles = (images: ImageRef[]) => images.filter(({ file }) => file === true).map(nameOf)

export function placePictures(text: string, images: ImageRef[], live: boolean) {
  const pictures: PlacedPicture[] = []
  const placed = new Set<string>()
  let marked = ""
  let end = 0
  for (const embed of embedsIn(text)) {
    if (embed.at < end) continue
    const image = sentFor(images, embed)
    const missing = image?.problem ?? (live ? "Sending" : "Not sent")
    marked += `${text.slice(end, embed.at)}![](/picture/${pictures.length})`
    end = embed.at + embed.source.length
    placed.add(embed.source)
    pictures.push(image && isSent(image) ? sentPicture(image) : { name: embed.label ?? embedName(embed), missing })
  }
  return { text: marked + text.slice(end), pictures, placed }
}

export const unplacedPictures = (images: ImageRef[], placed: Set<string>) =>
  images.filter((image) => isSent(image) && !placed.has(image.embed ?? "")).map(sentPicture)

export function useThreadPictures(): Picture[] {
  const { messages, streams, media, past } = useLive((live) => ({
    messages: live.messages,
    streams: live.streams,
    media: live.media,
    past: live.segmentView?.messages,
  }))
  const images = past === undefined ? conversationImages(messages, streams, media) : conversationImages(past, [], [])
  return images.flatMap(({ caption: name, data, mime, full, video = false }) => {
    const source = mediaSource(data, mime) ?? (video ? full : undefined)
    return source === undefined ? [] : [{ name, video, source, full: full ?? source }]
  })
}
