import { useEffect } from "react"
import { useMatchRoute, useNavigate, useParams } from "@tanstack/react-router"
import { useLive, useReady } from "@/data/live"
import { perform, workspace } from "@/data/shore"
import { latestCharacter, noteVisit } from "@/data/threads"

async function open(character: string, thread?: string) {
  if (thread !== undefined) {
    noteVisit(character, thread)
    return workspace.openThreadIn(character, thread)
  }
  const { opening, character: current } = workspace.getSnapshot()
  if (character !== (opening?.character ?? current)) await workspace.openCharacter(character)
}

export function useAddress() {
  const navigate = useNavigate()
  const matches = useMatchRoute()
  const { character, thread } = useParams({ strict: false })
  const ready = useReady()
  const current = useLive((live) => [live.character, live.thread, live.opening, live.allThreads])
  const undecided = matches({ to: "/" }) !== false || matches({ to: "/c/$character" }) !== false

  useEffect(() => {
    if (ready && character !== undefined) perform(() => open(character, thread))
  }, [ready, character, thread])

  useEffect(() => {
    const at = workspace.getSnapshot()
    if (!ready || at.opening !== null) return
    if (at.character === null) {
      const latest = latestCharacter(at)
      const beingOpened = at.characters.some(({ name }) => name === character)
      if (latest === undefined || at.allThreads.length === 0 || beingOpened) return
      if (undecided || character !== undefined) {
        void navigate({ to: "/c/$character", params: { character: latest }, replace: true })
      } else perform(() => open(latest))
      return
    }
    const here = character === undefined || (character === at.character && (thread ?? at.thread) === at.thread)
    if (here && !undecided) return
    void navigate({
      to: "/c/$character/t/$thread",
      params: { character: at.character, thread: at.thread ?? "main" },
      replace: true,
    })
  }, [ready, character, thread, undecided, current, navigate])
}
