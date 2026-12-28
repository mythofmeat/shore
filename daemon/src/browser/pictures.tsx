import { createContext, useContext, useState, type ReactNode } from "react";
import type { ImageRef } from "../protocol/types.ts";
import { embedName, embedsIn, isVideoFile, sentFor, type Embed } from "../engine/embeds.ts";
import { pictureSource, pictureUrl } from "./media.ts";
import { Icon } from "./ui/icons.tsx";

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
  if (failed) return <NamedPicture name={image.name ?? caption} title="Unable to play this video" video />;
  return <video className="picture picture-video" src={pictureUrl(image.path)} poster={pictureSource(image)} aria-label={caption} controls autoPlay loop muted playsInline preload="metadata" onError={() => setFailed(true)} />;
}

export function SentPicture({ image, open }: { image: ImageRef; open: OpenPicture }) {
  if (isVideoFile(image.path)) return <SentVideo image={image} />;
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

function NamedPicture({ name, title, video }: { name: string; title: string; video: boolean }) {
  return <span className="picture-name" title={title}><Icon name={video ? "video" : "image"} size={14} /><span>{name}</span></span>;
}

export function PictureNames({ pictures }: { pictures: readonly { caption: string; video?: boolean }[] }) {
  return pictures.length === 0 ? null : <div className="attached-files">{pictures.map(({ caption, video = false }, index) => <NamedPicture key={index} name={caption} title={caption} video={video} />)}</div>;
}

export function EmbeddedPicture({ embed }: { embed: Embed }): ReactNode {
  const pictures = useContext(Pictures);
  if (pictures === null) return embed.wikilink ? embed.source : embed.label ?? embed.target;
  const image = sentFor(pictures.images, embed);
  const name = embed.label ?? embedName(embed);
  if (image === undefined || !isSentPicture(image)) {
    const video = isVideoFile(embedName(embed));
    const why = image?.problem ?? (pictures.live ? "Sending…" : video ? "Video not sent" : "Image not sent");
    return <NamedPicture name={name} title={why} video={video} />;
  }
  if (!pictures.shown) return <NamedPicture name={image.name ?? name} title={pictureCaption(image)} video={isVideoFile(image.path)} />;
  return <SentPicture image={image} open={pictures.open} />;
}
