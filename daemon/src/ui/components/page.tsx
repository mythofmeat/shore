import type { ComponentProps, ReactNode } from "react"
import { rowList } from "@/components/rows"
import { SidebarToggle } from "@/components/sidebar-toggle"
import { Button } from "@/components/ui/button"
import { useTitle } from "@/data/title"
import { cn } from "@/lib/utils"

export function PageHeader({ children, actions }: { children?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 px-3">
      <SidebarToggle />
      <div className="flex min-w-0 items-center gap-1.5 text-sm *:truncate">{children}</div>
      <div className="ml-auto flex shrink-0 items-center gap-1">{actions}</div>
    </header>
  )
}

type PageProps = {
  title: string
  icon?: ReactNode
  note?: ReactNode
  parent?: ReactNode
  actions?: ReactNode
  children: ReactNode
}

export function Page({ title, icon, note, parent, actions, children }: PageProps) {
  useTitle(title)
  return (
    <>
      <PageHeader actions={actions}>{parent}</PageHeader>
      <div
        className="min-h-0 flex-1 scrollbar-thin scrollbar-gutter-stable overflow-y-auto outline-none"
        data-page
        tabIndex={-1}
        {...rowList}
      >
        <div className="mx-auto flex w-full max-w-chat flex-col gap-8 px-4 pt-6 pb-16">
          <div className="flex flex-col gap-1">
            <h1 className="flex items-center gap-3 text-2xl font-medium text-balance wrap-anywhere">
              {icon}
              {title}
            </h1>
            {note ? <p className="text-pretty text-muted-foreground">{note}</p> : null}
          </div>
          {children}
        </div>
      </div>
    </>
  )
}

export function Section({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1" aria-label={title}>
      <div className="flex min-h-7 items-center justify-between gap-2">
        <h2 className="text-sm text-muted-foreground">{title}</h2>
        {actions ? <div className="heading-actions">{actions}</div> : null}
      </div>
      {children}
    </section>
  )
}

export const SectionButton = ({ className, ...props }: ComponentProps<typeof Button>) => (
  <Button variant="ghost" size="xs" className={cn("font-normal text-muted-foreground", className)} {...props} />
)

export function Rows({ children }: { children: ReactNode }) {
  return <div className="flex flex-col divide-y">{children}</div>
}

export const Nothing = ({ children }: { children: ReactNode }) => <p className="text-muted-foreground">{children}</p>
