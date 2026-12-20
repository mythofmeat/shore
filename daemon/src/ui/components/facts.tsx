import type { ReactNode } from "react"

export const Facts = ({ children }: { children: ReactNode }) => <dl className="flex flex-col divide-y">{children}</dl>

export const Code = ({ children }: { children: ReactNode }) => (
  <code className="font-mono text-sm wrap-anywhere">{children}</code>
)

export function Fact({ name, code = false, children }: { name: string; code?: boolean; children?: ReactNode }) {
  if (children === undefined || children === null || children === "") return null
  return (
    <div className="flex flex-col gap-x-8 py-2.5 sm:flex-row sm:justify-between">
      <dt className="shrink-0">{name}</dt>
      <dd className="min-w-0 wrap-anywhere text-muted-foreground sm:text-right">
        {code ? <Code>{children}</Code> : children}
      </dd>
    </div>
  )
}
