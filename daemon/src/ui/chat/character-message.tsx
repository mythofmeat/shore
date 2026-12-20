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
import { MessageNotes } from "./message-notes"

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
  const showTimes = usePreferences((preferences) => preferences.showTimes)

  return (
    <Message>
      <MessageContent className="gap-3">
        <MessageNotes notes={message.notes} places={["before", "start", "instead"]} />
        {editing ? (
          <EditMessage message={message} close={() => editMessage(undefined)} />
        ) : (
          <Body text={message.content} blocks={message.content_blocks} images={message.images} />
        )}
        {message.failed === undefined ? null : (
          <p className="text-sm text-destructive">The reply broke off: {message.failed}</p>
        )}
        <MessageNotes notes={message.notes} places={["end", "after"]} />
        {editing ? null : (
          <MessageFooter className={cn("-mt-1.5 -ml-1.5 h-7 px-0", !latest && quiet)}>
            <CopyButton text={message.content} />
            {readOnly ? null : (
              <>
                {latest ? (
                  <IconButton label="Answer again" shortcut="regenerate" disabled={busy} onClick={answerAgain}>
                    <RefreshCwIcon />
                  </IconButton>
                ) : null}
                <Answers message={message} busy={busy} />
                <DropdownMenu>
                  <DropdownMenuTrigger render={<IconButton label="More" />}>
                    <EllipsisIcon />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent className="w-60">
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
              </>
            )}
            {showTimes ? <time className="ml-auto font-normal">{time(message.timestamp)}</time> : null}
          </MessageFooter>
        )}
      </MessageContent>
    </Message>
  )
}
