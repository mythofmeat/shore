import { createDialogHandle } from "@/components/ui/dialog"
import type { Purging } from "@/data/messages"
import type { Purged, ThreadView } from "@/data/types"

export const asks = {
  rename: createDialogHandle<ThreadView>(),
  archive: createDialogHandle<ThreadView[]>(),
  fork: createDialogHandle<ThreadView>(),
  purge: createDialogHandle<{ name: string; what: Purging }>(),
  purged: createDialogHandle<Purged>(),
  rollBack: createDialogHandle<string>(),
}
