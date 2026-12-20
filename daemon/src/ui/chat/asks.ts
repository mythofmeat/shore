import { createDialogHandle } from "@/components/ui/dialog"
import type { Message, ThreadView } from "@/data/types"

export const asks = {
  remove: createDialogHandle<Message>(),
  answers: createDialogHandle<Message>(),
  take: createDialogHandle<object>(),
  sumUp: createDialogHandle<object>(),
  handover: createDialogHandle<{ text: string }>(),
  pictures: createDialogHandle<object>(),
  prompt: createDialogHandle<ThreadView>(),
  system: createDialogHandle<object>(),
}
