import { createDialogHandle } from "@/components/ui/dialog"
import type { WebDevice } from "@/data/types"

export const asks = {
  signIn: createDialogHandle<object>(),
  signOut: createDialogHandle<object>(),
  password: createDialogHandle<{ set: boolean }>(),
  newKey: createDialogHandle<object>(),
  deleteKey: createDialogHandle<WebDevice>(),
}
