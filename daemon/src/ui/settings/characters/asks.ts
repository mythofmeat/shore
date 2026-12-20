import { createDialogHandle } from "@/components/ui/dialog"

export const asks = {
  create: createDialogHandle<object>(),
  remove: createDialogHandle<string>(),
}
