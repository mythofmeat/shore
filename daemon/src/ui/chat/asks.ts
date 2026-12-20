import { createDialogHandle } from "@/components/ui/dialog"
import type { Message } from "@/data/types"

export const asks = {
  remove: createDialogHandle<Message>(),
  take: createDialogHandle<object>(),
  sumUp: createDialogHandle<object>(),
  handover: createDialogHandle<{ text: string }>(),
}
