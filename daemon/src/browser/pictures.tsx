import { createContext, useContext, useState, type ReactNode } from "react";
import type { ImageRef } from "../protocol/types.ts";
import { embedName, embedsIn, sentFor, type Embed } from "../engine/embeds.ts";
import { mediaKind, type MediaKind } from "../util/media_kind.ts";
import { pictureSource, pictureUrl } from "./media.ts";
import { Icon, type IconName } from "./ui/icons.tsx";

export type OpenPicture = (source: string, caption: string) => void;

export interface SentPictures {
  images: readonly ImageRef[];
  open: OpenPicture;
  live: boolean;
  shown: boolean;
}

export const Pictures = createContext<SentPictures | null>(null);

export function isSentPicture(image: Pick<ImageRef, "embed" | "problem" | "path">): boolean {
  return typeof image.embed === "string" && (image.problem === undefined || image.problem === null) && image.path !== "";
}

export function pictureCaption(image: Pick<ImageRef, "caption" | "name" | "path">): string {
  return image.caption ?? image.name ?? image.path.split(/[\\/]/).at(-1) ?? "Picture";
}

export function unplacedPictures(images: readonly ImageRef[], texts: readonly string[]): ImageRef[] {
  const placed = new Set(texts.flatMap((text) => embedsIn(text).map((embed) => embed.source)));
  return images.filter((image) => isSentPicture(image) && !placed.has(image.embed ?? ""));
}

function SentVideo({ image }: { image: ImageRef }) {
  const caption = pictureCaption(image);
  const [failed, setFailed] = useState(false);
  if (failed) return <NamedPicture name={image.name ?? caption} title="Unable to play this video" kind="video" />;
  return <video className="picture picture-video" src={pictureUrl(image.path)} poster={pictureSource(image)} aria-label={caption} controls autoPlay loop muted playsInline preload="metadata" onError={() => setFailed(true)} />;
}

function SentAudio({ image }: { image: ImageRef }) {
  const caption = pictureCaption(image);
  const [failed, setFailed] = useState(false);
  if (failed) return <NamedPicture name={image.name ?? caption} title="Unable to play this audio" kind="audio" />;
  return <span className="sent-audio">
    <NamedPicture name={caption} title={image.name ?? caption} kind="audio" />
    <audio src={pictureUrl(image.path)} aria-label={caption} controls preload="metadata" onError={() => setFailed(true)} />
  </span>;
}

export function SentPicture({ image, open }: { image: ImageRef; open: OpenPicture }) {
  const kind = mediaKind(image.path);
  if (kind === "video") return <SentVideo image={image} />;
  if (kind === "audio") return <SentAudio image={image} />;
  const caption = pictureCaption(image);
  return <button type="button" className="picture" onClick={() => open(pictureUrl(image.path), image.name ?? caption)} aria-label={`Open ${caption}`}>
    <img src={pictureSource(image) ?? pictureUrl(image.path)} alt={caption} loading="lazy" />
  </button>;
}

export function FullPicture({ source, caption }: { source: string; caption: string }) {
  const [actual, setActual] = useState(false);
  return <div className={`lightbox-frame ${actual ? "actual" : ""}`}>
    <button type="button" className="lightbox-zoom" aria-pressed={actual} aria-label={actual ? "Fit image to window" : "View full size"} onClick={() => setActual(!actual)}>
      <img className="lightbox-image" src={source} alt={caption} />
    </button>
  </div>;
}

export function AttachedFile({ image }: { image: Pick<ImageRef, "name" | "path"> }) {
  const name = image.name ?? image.path.split(/[\\/]/).at(-1);
  return <span className="picture-name attached-file" title={name}><Icon name="attach" size={14} /><span>{name}</span></span>;
}

const KINDS: Readonly<Record<MediaKind, { icon: IconName; unsent: string }>> = {
  picture: { icon: "image", unsent: "Image not sent" },
  video: { icon: "video", unsent: "Video not sent" },
  audio: { icon: "audio", unsent: "Audio not sent" },
};

function NamedPicture({ name, title, kind }: { name: string; title: string; kind: MediaKind }) {
  return <span className="picture-name" title={title}><Icon name={KINDS[kind].icon} size={14} /><span>{name}</span></span>;
}

export function PictureNames({ pictures }: { pictures: readonly { caption: string; kind?: MediaKind }[] }) {
  return pictures.length === 0 ? null : <div className="attached-files">{pictures.map(({ caption, kind = "picture" }, index) => <NamedPicture key={index} name={caption} title={caption} kind={kind} />)}</div>;
}

export function EmbeddedPicture({ embed }: { embed: Embed }): ReactNode {
  const pictures = useContext(Pictures);
  if (pictures === null) return embed.wikilink ? embed.source : embed.label ?? embed.target;
  const image = sentFor(pictures.images, embed);
  const name = embed.label ?? embedName(embed);
  if (image === undefined || !isSentPicture(image)) {
    const kind = mediaKind(embedName(embed));
    return <NamedPicture name={name} title={image?.problem ?? (pictures.live ? "Sending…" : KINDS[kind].unsent)} kind={kind} />;
  }
  if (!pictures.shown) return <NamedPicture name={image.name ?? name} title={pictureCaption(image)} kind={mediaKind(image.path)} />;
  return <SentPicture image={image} open={pictures.open} />;
}
