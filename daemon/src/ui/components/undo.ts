import { toast } from "@/components/ui/toast"

export function offerUndo(title: string, undo: () => void) {
  const notice = toast.add({
    title,
    actionProps: {
      children: "Undo",
      onClick: () => {
        toast.close(notice)
        undo()
      },
    },
  })
}
