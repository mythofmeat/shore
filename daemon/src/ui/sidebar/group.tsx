import type { ReactNode } from "react"
import { ChevronDownIcon } from "lucide-react"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { SidebarGroup, SidebarGroupLabel, SidebarMenu } from "@/components/ui/sidebar"

type Folding = { folded: boolean; fold: (folded: boolean) => void; mark: ReactNode }

export function Group({ title, children, ...folding }: { title: string; children: ReactNode } & (Folding | object)) {
  if (!("fold" in folding)) {
    return (
      <SidebarGroup className="py-1">
        <SidebarGroupLabel className="text-muted-foreground">{title}</SidebarGroupLabel>
        <SidebarMenu>{children}</SidebarMenu>
      </SidebarGroup>
    )
  }
  const { folded, fold, mark } = folding
  return (
    <Collapsible open={!folded} onOpenChange={(open) => fold(!open)} render={<SidebarGroup className="py-1" />}>
      <SidebarGroupLabel
        render={<CollapsibleTrigger />}
        className="group/label gap-1 text-muted-foreground hover:text-sidebar-foreground"
      >
        <span className="truncate">{title}</span>
        <ChevronDownIcon className="opacity-0 transition group-not-aria-expanded/label:-rotate-90 group-not-aria-expanded/label:opacity-100 group-hover/label:opacity-100 group-focus-visible/label:opacity-100" />
        {folded ? <span className="ml-auto flex items-center">{mark}</span> : null}
      </SidebarGroupLabel>
      <CollapsibleContent>
        <SidebarMenu>{children}</SidebarMenu>
      </CollapsibleContent>
    </Collapsible>
  )
}
