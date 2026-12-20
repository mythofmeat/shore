import type { ReactNode } from "react"
import { Link, type LinkProps } from "@tanstack/react-router"
import { Options } from "@/components/options"
import { Row, RowAside, rowTarget, RowWords } from "@/components/row"

type LinkRowProps = {
  name: string
  icon?: ReactNode
  facts?: ReactNode
  when?: ReactNode
  mark?: ReactNode
  quiet?: boolean
  menu?: ReactNode
  action?: ReactNode
  title?: string
  thread?: string
} & Pick<LinkProps, "to" | "params" | "search">

export function LinkRow({
  name,
  icon,
  facts,
  when,
  mark,
  quiet = false,
  menu,
  action = menu ? <Options name={name} menu={menu} /> : undefined,
  title,
  thread,
  ...link
}: LinkRowProps) {
  return (
    <Row menu={menu} action={action} data-thread={thread}>
      <Link {...link} title={title} data-row className={rowTarget}>
        {icon}
        <RowWords name={name} facts={facts} quiet={quiet} />
        <RowAside covered={action !== undefined}>
          {mark}
          {when}
        </RowAside>
      </Link>
    </Row>
  )
}
