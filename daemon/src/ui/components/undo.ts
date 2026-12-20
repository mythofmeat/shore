import { toast } from "@/components/ui/toast"
import { workspace } from "@/data/shore"

const headedFor = () => {
  const { opening, character } = workspace.getSnapshot()
  return opening?.character ?? character
}

export function offerUndo(title: string, undo: () => void) {
  const character = headedFor()
  const stopWatching = workspace.subscribe(() => {
    if (headedFor() !== character) toast.close(notice)
  })
  const notice = toast.add({
    title,
    onClose: stopWatching,
    actionProps: {
      children: "Undo",
      onClick: () => {
        toast.close(notice)
        undo()
      },
    },
  })
}
