import { useRef, useState, type KeyboardEvent, type ReactNode } from "react"
import { ArrowUpIcon, PlusIcon, SquareIcon } from "lucide-react"
import { IconButton } from "@/components/icon-button"
import { InputGroup, InputGroupAddon, InputGroupTextarea } from "@/components/ui/input-group"
import { Spinner } from "@/components/ui/spinner"
import { useDraft, type DraftContent } from "@/data/drafts"
import { useLive } from "@/data/live"
import { BOX } from "@/data/message-box"
import type { ModelChoice } from "@/data/models"
import { usePreferences } from "@/data/preferences"
import { attach } from "@/data/sending"
import { perform, report } from "@/data/shore"
import { useIsMobile } from "@/hooks/use-mobile"
import { cn } from "@/lib/utils"
import { Attachments } from "./attachments"
import { ModelMenu } from "./model-menu"

const isEmpty = ({ text, images }: DraftContent) => text.trim() === "" && images.length === 0

export function Composer({
  name,
  conversation,
  choice,
  send,
  stop,
  pressed,
  children,
}: {
  name: string
  conversation: string
  choice: ModelChoice
  send: (content: DraftContent) => Promise<void>
  stop?: (() => void) | undefined
  pressed?: (event: KeyboardEvent, empty: boolean) => boolean
  children?: ReactNode
}) {
  const { draft, loaded, unsaved, edit } = useDraft(conversation)
  const [sending, setSending] = useState(false)
  const [dropping, setDropping] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const isMobile = useIsMobile()
  const enterSends = usePreferences((preferences) => preferences.enterSends)
  const { able, opening } = useLive((live) => ({
    able:
      live.status === "ready" &&
      live.halt?.halted !== true &&
      live.requests.find((request) => request.name === "message")?.available !== false,
    opening: live.opening !== null,
  }))
  const empty = isEmpty(draft)

  function submit() {
    if (empty || sending || !able || !loaded) return
    if (stop) {
      report("Wait for the reply to finish, or stop it first.")
      return
    }
    setSending(true)
    perform(() => send(draft).finally(() => setSending(false)))
  }

  function add(files: File[]) {
    if (files.length > 0) perform(async () => edit({ images: await attach(files, draft.images) }))
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return
    if (pressed?.(event, empty) === true) {
      event.preventDefault()
      return
    }
    if (event.key !== "Enter") return
    const plain = enterSends && !isMobile && !event.shiftKey && !event.altKey
    if (!plain && !event.ctrlKey && !event.metaKey) return
    event.preventDefault()
    submit()
  }

  return (
    <form
      ref={form}
      className="shrink-0 scrollbar-thin scrollbar-gutter-stable overflow-hidden"
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <div className="mx-auto w-full max-w-chat px-2 pb-3 sm:pb-5">
        <InputGroup
          className={cn("rounded-2xl bg-muted/50", dropping && "border-foreground/40 bg-muted")}
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes("Files")) return
            event.preventDefault()
            setDropping(true)
          }}
          onDragLeave={() => setDropping(false)}
          onDrop={(event) => {
            event.preventDefault()
            setDropping(false)
            add([...event.dataTransfer.files])
          }}
        >
          <Attachments
            files={draft.images}
            remove={(gone) => edit({ images: draft.images.filter((_, index) => index !== gone) })}
          />
          <InputGroupTextarea
            id={BOX}
            aria-label={`Message ${name}`}
            placeholder={`Message ${name}`}
            className="max-h-72 min-h-12 px-4 pt-3.5 text-base md:text-base"
            value={draft.text}
            readOnly={!loaded || opening}
            onChange={(event) => edit({ text: event.target.value })}
            onKeyDown={onKeyDown}
            onPaste={(event) => {
              const files = [...event.clipboardData.files]
              if (files.length === 0) return
              event.preventDefault()
              add(files)
            }}
            autoFocus={!isMobile}
          />
          <InputGroupAddon align="block-end" className="gap-1">
            <IconButton label="Add files" disabled={!loaded} onClick={() => picker.current?.click()}>
              <PlusIcon />
            </IconButton>
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              aria-label="Files to add"
              onChange={(event) => {
                add([...(event.target.files ?? [])])
                event.target.value = ""
              }}
            />
            {children}
            {unsaved ? <span className="truncate text-xs">Draft not saved</span> : null}
            <ModelMenu choice={choice} />
            {stop ? (
              <IconButton label="Stop" variant="default" size="icon" className="rounded-full" onClick={stop}>
                <SquareIcon className="fill-current" />
              </IconButton>
            ) : (
              <IconButton
                label="Send"
                type="submit"
                variant="default"
                size="icon"
                className="rounded-full"
                disabled={empty || sending || !able}
                focusableWhenDisabled
              >
                {sending ? <Spinner /> : <ArrowUpIcon />}
              </IconButton>
            )}
          </InputGroupAddon>
        </InputGroup>
      </div>
    </form>
  )
}
