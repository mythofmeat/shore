import { Link } from "@tanstack/react-router"
import { Loading } from "@/components/loading"
import { PageHeader } from "@/components/page"
import { Button } from "@/components/ui/button"
import { useLive } from "@/data/live"
import { useTitle } from "@/data/title"

export function Welcome() {
  const empty = useLive((live) => live.status === "ready" && live.characters.length === 0)
  useTitle()
  if (!empty) return <Loading />
  return (
    <>
      <PageHeader />
      <div className="mx-auto flex max-w-sm flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
        <h1 className="text-2xl font-medium">Welcome to Shore</h1>
        <p className="text-balance text-muted-foreground">
          Connect a model provider, then make your first character to talk to.
        </p>
        <div className="flex gap-2">
          <Button nativeButton={false} render={<Link to="/settings/$page" params={{ page: "providers" }} />}>
            Connect a provider
          </Button>
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link to="/settings/$page" params={{ page: "characters" }} />}
          >
            New character
          </Button>
        </div>
      </div>
    </>
  )
}
