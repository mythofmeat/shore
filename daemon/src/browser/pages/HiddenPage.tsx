import { hideThread } from "../chat/actions.ts";
import { hiddenOf, runningIn, shownUnread, threadLabel, waitingOf } from "../sidebar/order.ts";
import { rowTime, useNow } from "../sidebar/row_time.ts";
import { Mark, Working } from "../sidebar/ThreadRow.tsx";
import { useWindowFocused } from "../ui/hooks.ts";
import { Icon } from "../ui/icons.tsx";
import { openThreadNamed, Page, PageTitle, type Frame } from "./Page.tsx";

export function HiddenPage({ frame }: { frame: Frame }) {
  const { state } = frame;
  const now = useNow();
  const focused = useWindowFocused();
  const threads = hiddenOf(state.threads);
  const waiting = waitingOf(threads, state.thread, focused);
  const running = runningIn(state.running, state.character);
  const projectName = (id: string | undefined) => state.projects.find((project) => project.id === id)?.name;
  return <Page frame={frame} label="Hidden" crumbs={[{ label: "Hidden" }]}>
    <PageTitle icon="hide" title="Hidden">Hidden threads stay out of the sidebar, even when there is something new in them. Nothing else about them changes.</PageTitle>
    {threads.length === 0 ? <p className="pg-card pg-empty">No hidden threads. To hide one, right-click it in the sidebar.</p>
      : <ul className="pg-card pg-rows" aria-label="Hidden threads">{threads.map((thread) => <li key={thread.id} className="pg-row" data-thread={thread.id}>
        <Icon name="chat" size={16} /><button type="button" data-row className="pg-row-name link-button" onClick={() => openThreadNamed(thread.id)}>{threadLabel(thread)}</button>
        <Working says={running.get(thread.id)} /><Mark unread={shownUnread(thread, state.thread, focused)} waiting={waiting.includes(thread)} />
        <span className="pg-row-meta">{[projectName(thread.project) ?? [], rowTime(thread.last_active, now).text].flat().join(" · ")}</span>
        <button type="button" className="button small ghost" aria-label={`Show ${threadLabel(thread)} in the sidebar`} disabled={state.status !== "ready"} onClick={() => void hideThread(thread, false)}><Icon name="show" size={14} />Show</button>
      </li>)}</ul>}
  </Page>;
}
