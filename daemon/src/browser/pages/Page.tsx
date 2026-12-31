import { Fragment, type ReactNode } from "react";
import type { ChromeSnapshot } from "../workspace.ts";
import { ConnectionBanner, HaltBanner } from "../app/banner.tsx";
import { navigate, type Route } from "../app/route.ts";
import { threadPath } from "../../util/thread_address.ts";
import { perform, workspace } from "../app/state.ts";
import { Avatar } from "../ui/avatar.tsx";
import { ChooseCharacter } from "../sidebar/CharacterChoices.tsx";
import { SidebarToggle } from "../sidebar/SidebarToggle.tsx";
import { Icon, type IconName } from "../ui/icons.tsx";
import { rowKeys, useKeptRow } from "../ui/rows.ts";

export interface Frame { state: ChromeSnapshot; sidebarOpen: boolean; toggleSidebar: () => void; mobile: boolean }

export interface Crumb { label: string; route?: Route }

const day = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
const dayInYear = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
const weekdayInYear = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

function sameYear(time: number, now: number): boolean {
  return new Date(time).getFullYear() === new Date(now).getFullYear();
}

export function shortDay(at: string, now: number): string {
  const time = Date.parse(at);
  return (sameYear(time, now) ? day : dayInYear).format(time);
}

export function dayAndTime(at: string, now: number): { day: string; time: string } {
  const time = Date.parse(at);
  return { day: (sameYear(time, now) ? weekday : weekdayInYear).format(time), time: clock.format(time) };
}

export function openThreadNamed(thread: string): void {
  const character = workspace.getSnapshot().character;
  navigate({ view: "chat" }, character === null ? location.pathname : threadPath(character, thread));
  perform(() => workspace.openThread(thread));
}

export function PageTitle({ icon, title, action, children }: { icon: IconName; title: string; action?: ReactNode; children?: ReactNode }) {
  const heading = <h1 className="pg-title"><Icon name={icon} size={22} />{title}</h1>;
  return <>
    {action === undefined ? heading : <div className="pg-title-row">{heading}{action}</div>}
    {children === undefined ? null : <p className="pg-sub">{children}</p>}
  </>;
}

export function Section({ title, count, action, children }: { title: string; count?: string; action?: ReactNode; children: ReactNode }) {
  return <section className="pg-section" aria-label={title}>
    <div className="pg-head"><h2 className="pg-h2"><span>{title}</span>{count === undefined ? null : <span className="pg-count">{count}</span>}</h2>{action}</div>
    {children}
  </section>;
}

export function Page({ frame, label, crumbs, actions, children }: { frame: Frame; label: string; crumbs: readonly Crumb[]; actions?: ReactNode; children: ReactNode }) {
  const { state, sidebarOpen, toggleSidebar, mobile } = frame;
  const character = state.characters.find((each) => each.name === state.character);
  useKeptRow(".pg-scroll");
  return <div className="pg">
    <header className="topbar">
      <SidebarToggle state={state} open={sidebarOpen} mobile={mobile} toggle={toggleSidebar} />
      {state.character === null ? <div className="topbar-title"><span className="topbar-name">Shore</span></div> : <>
        <Avatar name={state.character} avatar={character?.avatar} size={30} />
        <div className="topbar-title">
          <span className="topbar-name">{state.character}</span>
          {crumbs.map((crumb, index) => {
            const route = crumb.route;
            return <Fragment key={index}><span className="topbar-separator">/</span>
              {index === crumbs.length - 1 || route === undefined ? <span className="topbar-thread">{crumb.label}</span> : <button type="button" className="topbar-crumb" onClick={() => navigate(route)}>{crumb.label}</button>}
            </Fragment>;
          })}
        </div>
      </>}
      {actions === undefined ? null : <div className="pg-actions">{actions}</div>}
    </header>
    <ConnectionBanner state={state} />
    <HaltBanner state={state} />
    <main className="pg-scroll" aria-label={label} tabIndex={-1} data-rows onKeyDown={rowKeys}>
      <div className="pg-page">
        {state.character === null ? <ChooseCharacter state={state} className="pg-none" /> : children}
      </div>
    </main>
  </div>;
}
