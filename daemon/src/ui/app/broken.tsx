import type { ErrorComponentProps } from "@tanstack/react-router"
import { LinkButton } from "@/components/link-button"
import { PageHeader } from "@/components/page"
import { Button } from "@/components/ui/button"
import { useTitle } from "@/data/title"
import { switchToV3 } from "@/data/version"
import { messageOf } from "@/data/words"

function Broken({ error }: ErrorComponentProps) {
  return (
    <div
      role="alert"
      className="mx-auto flex min-h-0 max-w-md flex-1 flex-col items-center justify-center gap-4 p-6 text-center"
    >
      <h1 className="text-2xl font-medium">This page broke</h1>
      <p className="text-pretty text-muted-foreground">
        Your threads are safe. Reloading usually helps. If it doesn’t, this is what went wrong:
      </p>
      <p className="max-h-60 max-w-full overflow-y-auto rounded-md bg-muted px-3 py-2 text-left font-mono text-sm wrap-anywhere">
        {messageOf(error)}
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button variant="outline" onClick={switchToV3}>
          Go back to v3
        </Button>
        <Button onClick={() => location.reload()}>Reload</Button>
      </div>
    </div>
  )
}

export function BrokenApp(props: ErrorComponentProps) {
  return (
    <div className="flex min-h-dvh flex-col">
      <Broken {...props} />
    </div>
  )
}

export function BrokenPage(props: ErrorComponentProps) {
  useTitle("This page broke")
  return (
    <>
      <PageHeader />
      <Broken {...props} />
    </>
  )
}

export function Lost() {
  useTitle("Nothing here")
  return (
    <>
      <PageHeader />
      <div className="mx-auto flex max-w-md flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
        <h1 className="text-2xl font-medium">Nothing here</h1>
        <p className="text-pretty text-muted-foreground">This address doesn’t lead to a page.</p>
        <LinkButton to="/">Go to your threads</LinkButton>
      </div>
    </>
  )
}
