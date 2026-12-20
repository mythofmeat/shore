import { createDialogHandle } from "@/components/ui/dialog"
import type { Purging } from "@/data/messages"
import type { Message, Purged, ThreadView } from "@/data/types"

export const asks = {
  remove: createDialogHandle<Message>(),
  purge: createDialogHandle<{ name: string; what: Purging }>(),
  purged: createDialogHandle<Purged>(),
  answers: createDialogHandle<Message>(),
  take: createDialogHandle<object>(),
  sumUp: createDialogHandle<object>(),
  handover: createDialogHandle<{ text: string }>(),
  pictures: createDialogHandle<object>(),
  prompt: createDialogHandle<ThreadView>(),
  system: createDialogHandle<object>(),
}
