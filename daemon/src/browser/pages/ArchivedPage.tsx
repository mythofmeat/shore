import { useState } from "react";
import type { ProjectView, ThreadView } from "../../protocol/operations.ts";
import { navigate } from "../app/route.ts";
import { unarchiveThread } from "../chat/actions.ts";
import { useAction } from "../settings/shared.tsx";
import { archivedAlone, archivedOf, threadLabel, threadsInProject } from "../sidebar/order.ts";
import { useNow } from "../sidebar/row_time.ts";
import { Icon } from "../ui/icons.tsx";
import { threadsAndWakes } from "../ui/words.ts";
import { openThreadNamed, Page, PageTitle, Section, shortDay, type Frame } from "./Page.tsx";
import { unarchiveProject } from "./project_dialogs.tsx";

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
  const every = archivedOf(state.threads);
  const threads = archivedAlone(state.threads, state.projects);
  const shown = query.trim() === "" ? threads : matching(every, state.projects, query);
  const projects = state.projects.filter((project) => project.archived !== undefined).sort((a, b) => (b.archived ?? "").localeCompare(a.archived ?? ""));
  const character = state.character ?? "The character";
  const projectName = (id: string | undefined) => state.projects.find((project) => project.id === id)?.name;
  const within = (project: ProjectView) => { const { heard, quiet } = threadsInProject(state.threads, project); return threadsAndWakes(heard.length, quiet.length); };
  const day = (at: string | undefined) => at === undefined ? "" : shortDay(at, now);
  const said = (...parts: (string | undefined)[]) => parts.filter((part) => part !== undefined && part !== "").join(" · ");
  return <Page frame={frame} label="Archived" crumbs={[{ label: "Archived" }]}>
    <PageTitle icon="archive" title="Archived">Archived threads are out of the sidebar and excluded from {character}’s context overview, but remain searchable in chat history.{projects.length === 0 ? "" : " A project’s threads are archived with it, and come back with it."}</PageTitle>
    {projects.length === 0 ? null : <Section title="Projects" count={String(projects.length)}>
      <ul className="pg-card pg-rows" aria-label="Archived projects">{projects.map((project) => <li key={project.id} className="pg-row">
        <Icon name="folder" size={16} /><button type="button" data-row className="pg-row-name link-button" onClick={() => navigate({ view: "project", id: project.id })}>{project.name}</button>
        <span className="pg-row-meta">{said(within(project), day(project.archived))}</span>
        <button type="button" className="button small ghost" aria-label={`Unarchive ${project.name}`} disabled={!ready || busy} onClick={() => void run(async () => await unarchiveProject(project))}><Icon name="unarchive" size={14} />Unarchive</button>
      </li>)}</ul>
    </Section>}
    <Section title="Threads" count={String(threads.length)}>
      <label className="sidebar-search pg-search"><Icon name="search" size={15} /><span className="sr-only">Search archived threads</span><input type="search" placeholder={`Search ${String(every.length)} archived threads`} value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      {shown.length === 0 ? <p className="pg-card pg-empty">{query.trim() === "" ? "No archived threads outside archived projects." : "No archived threads match."}</p>
        : <ul className="pg-card pg-rows" aria-label="Archived threads">{shown.map((thread) => <li key={thread.id} className="pg-row" data-thread={thread.id}>
          <Icon name="chat" size={16} /><button type="button" data-row className="pg-row-name link-button" onClick={() => openThreadNamed(thread.id)}>{threadLabel(thread)}</button>
          <span className="pg-row-meta">{said(projectName(thread.project), day(thread.archived))}</span>
          <button type="button" className="button small ghost" aria-label={`Unarchive ${threadLabel(thread)}`} disabled={!ready} onClick={() => void unarchiveThread(thread)}><Icon name="unarchive" size={14} />Unarchive</button>
        </li>)}</ul>}
    </Section>
  </Page>;
}
