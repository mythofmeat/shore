import { FileIcon, PencilIcon, ReplyIcon, Trash2Icon } from "lucide-react"
import { CopyButton } from "@/components/copy-button"
import { IconButton } from "@/components/icon-button"
import { PictureView } from "@/components/picture"
import { Attachment, AttachmentContent, AttachmentMedia, AttachmentTitle } from "@/components/ui/attachment"
import { Bubble, BubbleContent } from "@/components/ui/bubble"
import { Message, MessageContent, MessageFooter } from "@/components/ui/message"
import { attachedFiles, attachedPictures } from "@/data/pictures"
import { editMessage, useEditing } from "@/data/editing"
import { usePreferences } from "@/data/preferences"
import { answerAgain } from "@/data/sending"
import type { Message as MessageData } from "@/data/types"
import { time } from "@/lib/dates"
import { cn } from "@/lib/utils"
import { asks } from "./asks"
import { EditMessage } from "./edit-message"
import { quiet } from "./footer"
import { MessageNotes } from "./message-notes"

export function OwnMessage({
  message,
  unanswered,
  busy,
  readOnly,
}: {
  message: MessageData
  unanswered: boolean
  busy: boolean
  readOnly: boolean
}) {
  const editing = useEditing((state) => state.message === message.msg_id)
  const { showPictures, showTimes } = usePreferences()
  if (editing) return <EditMessage message={message} close={() => editMessage(undefined)} />

  return (
    <Message align="end">
      <MessageContent className="gap-1">
        {showPictures
          ? attachedPictures(message.images).map((picture) => <PictureView key={picture.name} picture={picture} />)
          : null}
        {attachedFiles(message.images).map((name) => (
          <Attachment key={name} size="sm">
            <AttachmentMedia>
              <FileIcon />
            </AttachmentMedia>
            <AttachmentContent>
              <AttachmentTitle>{name}</AttachmentTitle>
            </AttachmentContent>
          </Attachment>
        ))}
        {message.content === "" ? null : (
          <Bubble align="end" variant="muted">
            <BubbleContent className="rounded-2xl px-4 text-base whitespace-pre-wrap" data-words>
              {message.content}
            </BubbleContent>
          </Bubble>
        )}
        <MessageNotes notes={message.notes} />
        <MessageFooter className={cn("h-7 px-0", !unanswered && quiet)}>
          {showTimes ? <time className="px-1.5 font-normal">{time(message.timestamp)}</time> : null}
          <CopyButton text={message.content} />
          {readOnly ? null : (
            <>
              {unanswered ? (
                <IconButton label="Ask for a reply" disabled={busy} onClick={answerAgain}>
                  <ReplyIcon />
                </IconButton>
              ) : null}
              <IconButton label="Edit" onClick={() => editMessage(message.msg_id)}>
                <PencilIcon />
              </IconButton>
              <IconButton label="Delete…" onClick={() => asks.remove.openWithPayload(message)}>
                <Trash2Icon />
              </IconButton>
            </>
          )}
        </MessageFooter>
      </MessageContent>
    </Message>
  )
}
