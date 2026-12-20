import { createContext, createElement, useContext, type ComponentProps } from "react"
import { Streamdown, useIsCodeFenceIncomplete, type Components, type ExtraProps } from "streamdown/core"
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
} from "@/components/ui/code-block"
import { PictureView } from "@/components/picture"
import type { PlacedPicture } from "@/data/pictures"
import { useHighlightedCode } from "@/hooks/use-highlighted-code"
import { cn } from "@/lib/utils"

const tags = [
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "a",
  "strong",
  "blockquote",
  "hr",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "sup",
  "sub",
] as const

function plain(tag: (typeof tags)[number]) {
  return function Plain({ node: _node, className: _className, ...props }: ComponentProps<"div"> & ExtraProps) {
    return createElement(tag, props)
  }
}

const none: PlacedPicture[] = []

const Pictures = createContext(none)

function Image({ src = "", alt }: ComponentProps<"img"> & ExtraProps) {
  const pictures = useContext(Pictures)
  const picture = pictures[Number(/^\/picture\/(\d+)$/.exec(src)?.[1])]
  if (picture) return <PictureView picture={picture} />
  return <a href={src}>{alt || src}</a>
}

function Table({ node: _node, className: _className, ...props }: ComponentProps<"table"> & ExtraProps) {
  return (
    <div className="typeset-scroll" role="region" aria-label="Table" tabIndex={0}>
      <table {...props} />
    </div>
  )
}

function Fence({ code, language }: { code: string; language: string }) {
  const incomplete = useIsCodeFenceIncomplete()
  return (
    <CodeBlock className="border-transparent bg-muted/60 font-sans">
      <CodeBlockHeader>
        <CodeBlockTitle>{language || "text"}</CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton value={code} disabled={incomplete} />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent wrap lineNumbers>
        {useHighlightedCode(code, language).map((line, index) => (
          <CodeBlockLine key={index}>{line}</CodeBlockLine>
        ))}
      </CodeBlockContent>
    </CodeBlock>
  )
}

function Code({ node: _node, className, children, ...props }: ComponentProps<"code"> & ExtraProps) {
  if (!("data-block" in props)) return <code>{children}</code>
  return (
    <Fence
      code={typeof children === "string" ? children : ""}
      language={/language-(\S+)/.exec(className ?? "")?.[1] ?? ""}
    />
  )
}

const components = {
  ...Object.fromEntries(tags.map((tag) => [tag, plain(tag)])),
  img: Image,
  table: Table,
  code: Code,
} as Components

export function Markdown({
  text,
  pictures = none,
  streaming,
  className,
}: {
  text: string
  pictures?: PlacedPicture[]
  streaming?: boolean | undefined
  className?: string
}) {
  return (
    <Pictures value={pictures}>
      <Streamdown
        className={cn("typeset typeset-message", className)}
        components={components}
        controls={false}
        isAnimating={streaming === true}
        linkSafety={{ enabled: false }}
      >
        {text}
      </Streamdown>
    </Pictures>
  )
}
