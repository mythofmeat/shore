import { useRef, useState, type ReactNode } from "react"
import { ArrowUpIcon, PlusIcon, SquareIcon } from "lucide-react"
import { IconButton } from "@/components/icon-button"
import { InputGroup, InputGroupAddon } from "@/components/ui/input-group"
import { Spinner } from "@/components/ui/spinner"
import { useDraft, type DraftContent } from "@/data/drafts"
import { useLive } from "@/data/live"
import { useMessageBox, type MessageBox } from "@/data/message-box"
import type { ModelChoice } from "@/data/models"
import { usePreferences } from "@/data/preferences"
import { attach, readFiles } from "@/data/sending"
import { perform, report } from "@/data/shore"
import type { KeyInput } from "@/data/shortcuts"
import { useIsMobile } from "@/hooks/use-mobile"
import { cn } from "@/lib/utils"
import { Attachments } from "./attachments"
import { Box } from "./box"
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
  pressed?: (event: KeyInput, empty: boolean) => boolean
  children?: ReactNode
}) {
  const { draft, loaded, unsaved, edit } = useDraft(conversation)
  const [sending, setSending] = useState(false)
  const [reading, setReading] = useState(0)
  const [dropping, setDropping] = useState(false)
  const box = useRef<MessageBox>(null)
  const picker = useRef<HTMLInputElement>(null)
  const isMobile = useIsMobile()
  const { enterSends, vim } = usePreferences()
  const { able, opening } = useLive((live) => ({
    able:
      live.status === "ready" &&
      live.halt?.halted !== true &&
      live.requests.find((request) => request.name === "message")?.available !== false,
    opening: live.opening !== null,
  }))
  const empty = isEmpty(draft)
  const busy = sending || reading > 0
  useMessageBox(conversation, box)

  function submit() {
    if (empty || !able || !loaded) return
    if (stop) {
      report("Wait for the reply to finish, or stop it first.")
      return
    }
    if (busy) return
    setSending(true)
    perform(() => send(draft).finally(() => setSending(false)))
  }

  function add(files: File[]) {
    if (files.length === 0) return
    setReading((batches) => batches + 1)
    perform(async () => {
      const read = await readFiles(files).finally(() => setReading((batches) => batches - 1))
      edit((now) => attach(read, now))
    })
  }

  function entered({
    ctrlKey,
    metaKey,
    shiftKey,
    altKey,
  }: Pick<KeyInput, "ctrlKey" | "metaKey" | "shiftKey" | "altKey">) {
    const plain = enterSends && !isMobile && !shiftKey && !altKey
    if (!plain && !ctrlKey && !metaKey) return false
    submit()
    return true
  }

  return (
    <form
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
            remove={(gone) => edit(({ images }) => ({ images: images.toSpliced(gone, 1) }))}
          />
          <Box
            ref={box}
            label={`Message ${name}`}
            text={draft.text}
            editable={loaded && !opening}
            autoFocus={!isMobile}
            vim={vim && !isMobile}
            change={(text) => edit(() => ({ text }))}
            pressed={(event) => pressed?.(event, empty) === true}
            submit={entered}
            paste={add}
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
                disabled={empty || busy || !able}
                focusableWhenDisabled
              >
                {busy ? <Spinner /> : <ArrowUpIcon />}
              </IconButton>
            )}
          </InputGroupAddon>
        </InputGroup>
      </div>
    </form>
  )
}
