import type { ReactNode } from "react"
import { rowInstead } from "@/components/rows"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  type DialogHandle,
} from "@/components/ui/dialog"
import { FieldError, FieldGroup } from "@/components/ui/field"
import { useAction } from "@/data/operations"

type Children<Payload> = (payload: Payload, close: () => void) => ReactNode

export function PayloadDialog<Payload>({
  handle,
  className,
  children,
}: {
  handle: DialogHandle<Payload>
  className?: string
  children: Children<Payload>
}) {
  return (
    <Dialog handle={handle}>
      {({ payload }) => (
        <DialogContent className={className} finalFocus={() => rowInstead() ?? true}>
          {payload === undefined ? null : children(payload, () => handle.close())}
        </DialogContent>
      )}
    </Dialog>
  )
}

export function DialogForm({
  title,
  description,
  action,
  destructive = false,
  disabled = false,
  submit,
  close,
  children,
}: {
  title: string
  description?: ReactNode
  action: string
  destructive?: boolean
  disabled?: boolean
  submit: () => Promise<unknown>
  close: () => void
  children?: ReactNode
}) {
  const work = useAction(submit, { saysItself: true })
  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault()
        work.mutate(undefined, { onSuccess: close })
      }}
    >
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        {description ? <DialogDescription>{description}</DialogDescription> : null}
      </DialogHeader>
      {children ? <FieldGroup>{children}</FieldGroup> : null}
      <FieldError>{work.error?.message}</FieldError>
      <DialogFooter>
        <DialogClose render={<Button variant="ghost" />}>Cancel</DialogClose>
        <Button type="submit" variant={destructive ? "destructive" : "default"} disabled={disabled || work.isPending}>
          {action}
        </Button>
      </DialogFooter>
    </form>
  )
}
