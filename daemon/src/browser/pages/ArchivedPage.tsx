import { useState } from "react";
import type { ProjectView, ThreadView } from "../../protocol/operations.ts";
import { navigate } from "../app/route.ts";
import { workspace } from "../app/state.ts";
import { unarchiveThread } from "../chat/actions.ts";
import { useAction } from "../settings/shared.tsx";
import { archivedOf } from "../sidebar/order.ts";
import { threadLabel } from "../sidebar/Sidebar.tsx";
import { useNow } from "../sidebar/row_time.ts";
import { Icon } from "../ui/icons.tsx";
import { openThreadNamed, Page, PageTitle, Section, shortDay, type Frame } from "./Page.tsx";

export function matching(threads: readonly ThreadView[], projects: readonly ProjectView[], query: string): ThreadView[] {
  const needle = query.trim().toLowerCase();
  const projectName = (id: string | undefined) => projects.find((project) => project.id === id)?.name ?? "";
  return threads.filter((thread) => `${threadLabel(thread)} ${thread.id} ${projectName(thread.project)}`.toLowerCase().includes(needle));
}

export function ArchivedPage({ frame }: { frame: Frame }) {
  const { state } = frame;
  const now = useNow();
  const [query, setQuery] = useState("");
  const { busy, run } = useAction();
  const ready = state.status === "ready";
  const threads = archivedOf(state.threads);
  const shown = matching(threads, state.projects, query);
  const projects = state.projects.filter((project) => project.archived !== undefined);
  const character = state.character ?? "The character";
  const projectName = (id: string | undefined) => state.projects.find((project) => project.id === id)?.name;
  return <Page frame={frame} label="Archived" crumbs={[{ label: "Archived" }]}>
    <PageTitle icon="archive" title="Archived">Archived threads are out of your list and out of {character}’s overview. {character} can still find them in the chat history if it goes looking.</PageTitle>
    {projects.length === 0 ? null : <Section title="Projects" count={String(projects.length)}>
      <ul className="pg-card pg-rows" aria-label="Archived projects">{projects.map((project) => <li key={project.id} className="pg-row">
        <Icon name="folder" size={16} /><button type="button" className="pg-row-name link-button" onClick={() => navigate({ view: "project", id: project.id })}>{project.name}</button>
        <span className="pg-row-meta">{project.archived === undefined ? "" : shortDay(project.archived, now)}</span>
        <button type="button" className="button small ghost" disabled={!ready || busy} onClick={() => void run(async () => {
          workspace.noteProjects((await workspace.actions.run("edit_project", { id: project.id, archived: false })).projects);
          return `Unarchived ${project.name}`;
        })}><Icon name="unarchive" size={14} />Unarchive</button>
      </li>)}</ul>
    </Section>}
    <Section title="Threads" count={String(threads.length)}>
      <label className="sidebar-search pg-search"><Icon name="search" size={15} /><span className="sr-only">Search archived threads</span><input type="search" placeholder={`Search ${String(threads.length)} archived threads`} value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      {shown.length === 0 ? <p className="pg-card pg-empty">{threads.length === 0 ? "No archived threads." : "No archived threads match."}</p>
        : <ul className="pg-card pg-rows" aria-label="Archived threads">{shown.map((thread) => <li key={thread.id} className="pg-row">
          <Icon name="chat" size={16} /><button type="button" className="pg-row-name link-button" onClick={() => openThreadNamed(thread.id)}>{threadLabel(thread)}</button>
          <span className="pg-row-meta">{[projectName(thread.project), thread.archived === undefined ? undefined : shortDay(thread.archived, now)].filter((part) => part !== undefined).join(" · ")}</span>
          <button type="button" className="button small ghost" disabled={!ready} onClick={() => void unarchiveThread(thread)}><Icon name="unarchive" size={14} />Unarchive</button>
        </li>)}</ul>}
    </Section>
  </Page>;
}
