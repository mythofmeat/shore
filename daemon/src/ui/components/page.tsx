import type { ReactNode } from "react"
import { SidebarTrigger } from "@/components/ui/sidebar"
import { useTitle } from "@/data/title"

export function PageHeader({ children, actions }: { children?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 px-3">
      <SidebarTrigger className="text-muted-foreground" />
      <div className="flex min-w-0 items-center gap-1.5 text-sm">{children}</div>
      <div className="ml-auto flex shrink-0 items-center gap-1">{actions}</div>
    </header>
  )
}

type PageProps = { title: string; parent?: ReactNode; actions?: ReactNode; children: ReactNode }

export function Page({ title, parent, actions, children }: PageProps) {
  useTitle(title)
  return (
    <>
      <PageHeader actions={actions}>{parent}</PageHeader>
      <div
        className="min-h-0 flex-1 scrollbar-thin scrollbar-gutter-stable overflow-y-auto outline-none"
        data-page
        tabIndex={-1}
      >
        <div className="mx-auto flex w-full max-w-chat flex-col gap-8 px-4 pt-6 pb-16">
          <h1 className="text-2xl font-medium">{title}</h1>
          {children}
        </div>
      </div>
    </>
  )
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      <h2 className="text-sm text-muted-foreground">{title}</h2>
      {children}
    </section>
  )
}

export function Rows({ children }: { children: ReactNode }) {
  return <div className="flex flex-col divide-y">{children}</div>
}
