import { useEffect, useMemo } from "react"
import { Loading } from "@/components/loading"
import { Button } from "@/components/ui/button"
import { MessageScrollerProvider } from "@/components/ui/message-scroller"
import { Spinner } from "@/components/ui/spinner"
import { useContextUse, useSummingUp } from "@/data/context"
import { threadDraft } from "@/data/drafts"
import { useCharacter, useLive, useReady, useThread } from "@/data/live"
import { useThreadModel } from "@/data/models"
import { sendMessage, stop } from "@/data/sending"
import { readMarks, workspace } from "@/data/shore"
import { readOnlyThread, threadLabel } from "@/data/threads"
import { useTitle } from "@/data/title"
import { useReplying } from "@/data/transcript"
import type { ThreadView } from "@/data/types"
import { unarchiveThread } from "@/threads/actions"
import { asks } from "./asks"
import { Composer } from "./composer"
import { PartBar } from "./earlier"
import { ThreadHeader } from "./header"
import { pressedInBox } from "./keys"
import { SelectedText } from "./selected-text"
import { Transcript } from "./transcript"

function useReadMarks() {
  useEffect(() => {
    const { check } = readMarks
    const leaving = new AbortController()
    check()
    addEventListener("focus", check, { signal: leaving.signal })
    document.addEventListener("visibilitychange", check, { signal: leaving.signal })
    leaving.signal.addEventListener("abort", workspace.subscribe(check))
    return () => leaving.abort()
  }, [])
}

function ArchivedBar({ thread }: { thread: ThreadView }) {
  const ready = useReady()
  return (
    <div className="mx-auto flex w-full max-w-chat items-center justify-between gap-3 px-4 pb-5 text-sm text-muted-foreground">
      This thread is archived, so you can only read it.
      <Button variant="outline" disabled={!ready} onClick={() => unarchiveThread(thread)}>
        Bring it back
      </Button>
    </div>
  )
}

function Full() {
  const name = useCharacter()
  const use = useContextUse()
  const summing = useSummingUp()
  const ready = useReady()
  if (summing) {
    return (
      <p
        role="status"
        className="mx-auto flex w-full max-w-chat items-center gap-2 px-4 pb-2 text-sm text-muted-foreground"
      >
        <Spinner />
        {name} is summing up the thread.
      </p>
    )
  }
  if (use?.room !== "none") return null
  return (
    <div role="alert" className="mx-auto flex w-full max-w-chat items-center justify-between gap-3 px-4 pb-2 text-sm">
      This thread is full. Sum it up to carry on.
      <Button variant="outline" size="sm" disabled={!ready} onClick={() => asks.sumUp.openWithPayload({})}>
        Sum it up
      </Button>
    </div>
  )
}

function ThreadComposer({ character, thread }: { character: string; thread: string }) {
  const choice = useThreadModel()
  const replying = useReplying()
  return (
    <Composer
      name={character}
      conversation={threadDraft(character, thread)}
      choice={choice}
      send={(content) => sendMessage(character, thread, content)}
      stop={replying ? stop : undefined}
      pressed={(event, empty) => pressedInBox(event, empty, replying)}
    />
  )
}

export function ThreadPage() {
  useReadMarks()
  const character = useCharacter()
  const { id, part, made } = useLive((live) => ({
    id: live.thread,
    part: live.segmentView?.segment.index,
    made: live.status === "ready",
  }))
  const listed = useThread(id ?? undefined)
  useTitle(listed ? threadLabel(listed) : "", character)
  const thread = useMemo(
    () => listed ?? (id === null ? undefined : { id, created_at: "", current: true }),
    [listed, id],
  )
  if (thread === undefined) return made ? null : <Loading />
  const readOnly = readOnlyThread(thread)
  const key = `${character}/${thread.id}`

  return (
    <>
      <ThreadHeader thread={thread} />
      <PartBar thread={thread.id} />
      <MessageScrollerProvider key={`${key}/${part ?? ""}`} autoScroll defaultScrollPosition="last-anchor">
        <Transcript readOnly={readOnly} />
      </MessageScrollerProvider>
      <SelectedText readOnly={readOnly} />
      {readOnly ? (
        <ArchivedBar thread={thread} />
      ) : (
        <>
          <Full />
          <ThreadComposer key={key} character={character} thread={thread.id} />
        </>
      )}
    </>
  )
}
