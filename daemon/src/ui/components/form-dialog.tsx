import { useEffect, useRef, useState, type ReactNode } from "react"
import { useLocation } from "@tanstack/react-router"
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
import { focusBox } from "@/data/message-box"
import { useAction } from "@/data/operations"
import { useIsMobile } from "@/hooks/use-mobile"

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
  const { pathname } = useLocation()
  const [opened, setOpened] = useState(pathname)
  const content = useRef<HTMLDivElement>(null)
  const isMobile = useIsMobile()
  const left = pathname !== opened

  useEffect(() => {
    if (left) handle.close()
  }, [left, handle])

  const focusFirst = () => {
    if (content.current?.contains(document.activeElement)) return false
    return content.current?.querySelector<HTMLElement>("button[type=submit]:enabled") ?? true
  }

  const focusAfter = () => {
    if (document.getElementById("root")?.contains(document.activeElement)) return false
    const row = rowInstead()
    if (row === undefined && (isMobile || !left)) return true
    if (row) row.focus()
    else focusBox()
    return false
  }

  return (
    <Dialog handle={handle} onOpenChange={(open) => (open ? setOpened(pathname) : undefined)}>
      {({ payload }) => (
        <DialogContent ref={content} className={className} initialFocus={focusFirst} finalFocus={focusAfter}>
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
