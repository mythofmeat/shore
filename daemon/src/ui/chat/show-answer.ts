import { toast } from "@/components/ui/toast"
import { showAnswer } from "@/data/messages"
import type { Message } from "@/data/types"

export async function showAndTell(message: Message, position: number) {
  const { note } = await showAnswer(message, position)
  if (note !== undefined) toast.add({ title: note })
}
