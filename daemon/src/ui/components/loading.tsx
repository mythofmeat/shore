import { Spinner } from "@/components/ui/spinner"

export function Loading() {
  return (
    <div className="flex flex-1 animate-in items-center justify-center text-muted-foreground delay-500 duration-300 fill-mode-both fade-in">
      <Spinner className="size-5" />
    </div>
  )
}
