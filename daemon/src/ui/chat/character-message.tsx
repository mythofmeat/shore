import { useRef } from "react"
import { EllipsisIcon, PencilIcon, RefreshCwIcon, ShuffleIcon, Trash2Icon } from "lucide-react"
import { CopyButton } from "@/components/copy-button"
import { IconButton } from "@/components/icon-button"
import { Shortcut } from "@/components/shortcut"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Message, MessageContent, MessageFooter } from "@/components/ui/message"
import { editMessage, useEditing } from "@/data/editing"
import { shownPosition, useMarks, wholeMark } from "@/data/marks"
import { useWrittenWith } from "@/data/messages"
import { usePreferences } from "@/data/preferences"
import { answerAgain } from "@/data/sending"
import type { Message as MessageData } from "@/data/types"
import { time } from "@/lib/dates"
import { cn } from "@/lib/utils"
import { Answers } from "./answers"
import { asks } from "./asks"
import { Body } from "./body"
import { EditMessage } from "./edit-message"
import { quiet } from "./footer"
import { usePhraseHighlights } from "./highlights"
import { MessageNotes } from "./message-notes"
import { PhraseMarks, Thumbs } from "./rating"

function MoreMenu({ message, latest, busy }: { message: MessageData; latest: boolean; busy: boolean }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<IconButton label="More" />}>
        <EllipsisIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-52">
        <DropdownMenuGroup>
          {latest ? (
            <DropdownMenuItem disabled={busy} onClick={() => asks.take.openWithPayload({})}>
              <ShuffleIcon />
              Another take…
              <Shortcut id="take" />
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onClick={() => editMessage(message.msg_id)}>
            <PencilIcon />
            Edit
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => asks.remove.openWithPayload(message)}>
            <Trash2Icon />
            Delete…
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function Written({ message }: { message: MessageData }) {
  const { showTimes, showModel } = usePreferences()
  const model = useWrittenWith(message)
  const when = `${message.origin === "autonomous" ? "During a wake, " : ""}${time(message.timestamp)}`
  return (
    <div className="ml-auto flex min-w-0 gap-3 pl-3 font-normal">
      {showModel && model ? <span className="truncate">{model}</span> : null}
      {showTimes ? <time className="shrink-0">{when}</time> : null}
    </div>
  )
}

export function CharacterMessage({
  message,
  latest,
  busy,
  readOnly,
}: {
  message: MessageData
  latest: boolean
  busy: boolean
  readOnly: boolean
}) {
  const editing = useEditing((state) => state.message === message.msg_id)
  const showModel = usePreferences((preferences) => preferences.showModel)
  const words = useRef<HTMLDivElement>(null)
  const attempt = useMarks(message)
  const rated = { message, position: shownPosition(message, attempt), place: "row" as const }
  usePhraseHighlights(message.msg_id, words, attempt)

  return (
    <Message>
      <MessageContent className="gap-3">
        <MessageNotes notes={message.notes} places={["before", "start", "instead"]} />
        {editing ? (
          <EditMessage message={message} close={() => editMessage(undefined)} />
        ) : (
          <div ref={words} className="contents" data-words>
            <Body text={message.content} blocks={message.content_blocks} images={message.images} />
          </div>
        )}
        {message.failed === undefined ? null : (
          <p className="text-sm text-destructive">The reply broke off: {message.failed}</p>
        )}
        <MessageNotes notes={message.notes} places={["end", "after"]} />
        <PhraseMarks rated={rated} attempt={attempt} />
        {editing ? null : (
          <MessageFooter
            className={cn("-mt-1.5 -ml-1.5 h-7 px-0", !latest && !showModel && !wholeMark(attempt) && quiet)}
          >
            <CopyButton text={message.content} />
            <Thumbs rated={rated} attempt={attempt} />
            {readOnly ? null : (
              <>
                {latest ? (
                  <IconButton label="Answer again" shortcut="regenerate" disabled={busy} onClick={answerAgain}>
                    <RefreshCwIcon />
                  </IconButton>
                ) : null}
                <Answers message={message} busy={busy} />
                <MoreMenu message={message} latest={latest} busy={busy} />
              </>
            )}
            <Written message={message} />
          </MessageFooter>
        )}
      </MessageContent>
    </Message>
  )
}
