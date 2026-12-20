import { PictureView } from "@/components/picture"
import { Message, MessageContent, MessageFooter } from "@/components/ui/message"
import { TraceLine, TraceTitle } from "@/components/ui/trace"
import { livePictures } from "@/data/pictures"
import { usePreferences } from "@/data/preferences"
import type { Reply } from "@/data/transcript"
import { Body } from "./body"

export function ReplyInProgress({ reply }: { reply: Reply }) {
  const showPictures = usePreferences((preferences) => preferences.showPictures)
  return (
    <Message aria-busy>
      <MessageContent className="gap-3">
        {reply.blocks.length === 0 ? (
          <TraceLine status="running" role="status">
            <TraceTitle>Thinking</TraceTitle>
          </TraceLine>
        ) : (
          <Body text="" blocks={reply.blocks} live={!reply.done} />
        )}
        {showPictures
          ? livePictures(reply.images).map((picture) => <PictureView key={picture.name} picture={picture} />)
          : null}
        {reply.cut ? (
          <p className="text-sm text-muted-foreground">Only the latest part is shown until the reply is finished.</p>
        ) : null}
        <MessageFooter className="-mt-1.5 h-7" />
      </MessageContent>
    </Message>
  )
}
