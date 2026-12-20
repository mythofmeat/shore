import type { ReactNode } from "react"
import { ChevronDownIcon } from "lucide-react"
import { Options, WithMenu } from "@/components/options"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { SidebarGroup, SidebarGroupLabel, SidebarMenu } from "@/components/ui/sidebar"

type Folding = { folded: boolean; fold: (folded: boolean) => void; mark: ReactNode }

function Heading({ title, folded, mark }: { title: string; folded: boolean; mark: ReactNode }) {
  return (
    <SidebarGroupLabel
      data-row
      render={<CollapsibleTrigger />}
      className="group/label w-full min-w-0 shrink gap-1 text-muted-foreground hover:text-sidebar-foreground"
    >
      <span className="truncate">{title}</span>
      <ChevronDownIcon className="opacity-0 transition group-not-aria-expanded/label:-rotate-90 group-not-aria-expanded/label:opacity-100 group-hover/label:opacity-100 group-focus-visible/label:opacity-100" />
      {folded ? <span className="ml-auto flex items-center">{mark}</span> : null}
    </SidebarGroupLabel>
  )
}

export function Group({
  title,
  menu,
  children,
  ...folding
}: { title: string; menu?: ReactNode; children: ReactNode } & (Folding | object)) {
  if (!("fold" in folding)) {
    return (
      <SidebarGroup className="py-1">
        <SidebarGroupLabel className="text-muted-foreground">{title}</SidebarGroupLabel>
        <SidebarMenu>{children}</SidebarMenu>
      </SidebarGroup>
    )
  }
  const { folded, fold, mark } = folding
  const heading = <Heading title={title} folded={folded} mark={mark} />
  return (
    <Collapsible open={!folded} onOpenChange={(open) => fold(!open)} render={<SidebarGroup className="py-1" />}>
      {menu ? (
        <WithMenu name={title} menu={menu} render={<div className="group/heading flex items-center" />}>
          {heading}
          <div className="opacity-0 group-hover/heading:opacity-100 group-has-focus-visible/heading:opacity-100 has-aria-expanded:opacity-100 max-md:hidden">
            <Options name={title} menu={menu} size="icon-xs" side="right" align="start" />
          </div>
        </WithMenu>
      ) : (
        heading
      )}
      <CollapsibleContent>
        <SidebarMenu>{children}</SidebarMenu>
      </CollapsibleContent>
    </Collapsible>
  )
}
