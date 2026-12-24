import { useEffect, useRef, useState } from "react";
import type { ProjectView, ReminderView, ThreadView } from "../../protocol/operations.ts";
import { navigate, replaceRoute } from "../app/route.ts";
import { pinnedFolders, pinnedProjects, PROJECT_SORT_KEY, usePinnedFolders, usePinnedProjects } from "../app/state.ts";
import { useFolderMenu } from "../sidebar/folder_menu.tsx";
import { folderKey, folderNames, foremost, liveProjects, runningIn, threadsInProject, type Doing } from "../sidebar/order.ts";
import { useProjectMenu } from "../sidebar/project_menu.tsx";
import { useRowMenu } from "../sidebar/row_menu.ts";
import { rowTime, useNow } from "../sidebar/row_time.ts";
import { Working } from "../sidebar/ThreadRow.tsx";
import { IconButton, Menu, PointMenu, type MenuItem } from "../ui/controls.tsx";
import { useStoredText } from "../ui/hooks.ts";
import { Icon } from "../ui/icons.tsx";
import { counted, listed, sentenceCase } from "../ui/words.ts";
import { everyWords } from "./ActivityPage.tsx";
import { Page, PageTitle, shortDay, type Frame } from "./Page.tsx";
import { ProjectDialog } from "./ProjectPage.tsx";
import { COLUMNS, parseSort, sortedBy, sortLines, sortText, type Column, type Sort } from "./project_sort.ts";
import { NEVER_WOKE, onTrigger, wakeRate, wakesOf, type Wake } from "./wakes.ts";

export interface ProjectLine { project: ProjectView; heard: ThreadView[]; quiet: ThreadView[]; reminders: ReminderView[]; last: string | undefined }

export function projectLines(projects: readonly ProjectView[], threads: readonly ThreadView[], reminders: readonly ReminderView[]): ProjectLine[] {
  return liveProjects(projects).map((project) => {
    const { heard, quiet } = threadsInProject(threads, project);
    const times = [...heard, ...quiet].flatMap((thread) => thread.last_active ?? []).sort((a, b) => a.localeCompare(b));
    return { project, heard, quiet, reminders: reminders.filter((reminder) => reminder.project === project.id), last: times.at(-1) };
  }).sort((a, b) => (b.last ?? "").localeCompare(a.last ?? "") || Number(b.reminders.length > 0) - Number(a.reminders.length > 0));
}

export function projectsSummary(lines: readonly ProjectLine[]): string {
  const open = lines.filter(({ heard }) => heard.length > 0).length;
  const behind = lines.filter(({ heard, reminders }) => heard.length === 0 && reminders.length > 0).length;
  const parts = [
    { count: open, one: "has threads to open", many: "have threads to open" },
    { count: behind, one: "runs only in the background", many: "run only in the background" },
    { count: lines.length - open - behind, one: "is idle", many: "are idle" },
  ].filter(({ count }) => count > 0);
  return `${listed(parts.map(({ count, one, many }, index) => `${index === 0 ? counted(count, "project") : String(count)} ${count === 1 ? one : many}`))}.`;
}

export function backgroundWords(reminders: readonly ReminderView[], wakes: readonly Wake[], now: number): string | undefined {
  const triggers = reminders.filter(onTrigger);
  const words = [...new Set(reminders.filter((reminder) => !onTrigger(reminder)).map((reminder) => everyWords(reminder.every) ?? `once on ${shortDay(reminder.at, now)}`))];
  const rate = wakeRate(triggers, wakes, now);
  const checks = new Set(triggers.map((reminder) => everyWords(reminder.every)));
  const parts = [
    ...(words.length === 0 ? [] : [listed(words.length <= 2 ? words : [...words.slice(0, 2), `${String(words.length - 2)} more`])]),
    ...(triggers.length === 0 ? [] : [...(rate === NEVER_WOKE && checks.size === 1 ? [`checked ${[...checks].join("")}`] : []), rate]),
  ];
  return parts.length === 0 ? undefined : sentenceCase(parts.join(" · "));
}

function Row({ line: { project, heard, reminders, last }, wakes, now, doing, pinned, items, pin }: {
  line: ProjectLine; wakes: readonly Wake[]; now: number; doing: Doing | undefined; pinned: boolean; items: readonly MenuItem[]; pin: () => void;
}) {
  const menu = useRowMenu();
  const threads = heard.length === 0 ? [] : [counted(heard.length, "thread")];
  const behind = backgroundWords(reminders, wakes, now);
  const meta = [...threads, ...(behind === undefined ? [] : [behind])];
  const when = last === undefined ? { text: "Never", title: "No messages yet" } : rowTime(last, now);
  return <div role="row" className={`pj-row ${menu.at === null ? "" : "menu-open"}`} {...menu.handlers}>
    <div role="cell" className="pj-project">
      <button type="button" data-row className="pj-open" title={when.title} onClick={() => { if (!menu.swallowClick()) navigate({ view: "project", id: project.id }); }}>
        <Icon name="folder" size={16} />
        <span className="pj-words">
          <span className="pj-name">{project.name}</span>
          {project.folder === undefined ? null : <span className="pj-folder">{project.folder}</span>}
          <span className="pj-meta">{meta.join(" · ") || "Idle"}</span>
        </span>
        <Working says={doing} />
      </button>
    </div>
    <div role="cell" className="pj-cell">{threads.length === 0 ? <span className="pj-none">None</span> : threads}</div>
    <div role="cell" className="pj-cell">{behind ?? <span className="pj-none">Nothing set</span>}</div>
    <div role="cell" className="pj-when">{when.text}</div>
    <div role="cell" className="pj-actions">
      <IconButton icon="pin" size={16} className="pj-pin" label={pinned ? `Unpin ${project.name}` : `Pin ${project.name} to the sidebar`} aria-pressed={pinned} onClick={pin} />
      <IconButton icon="more" size={16} label={`Options for ${project.name}`} aria-haspopup="menu" aria-expanded={menu.at !== null} onClick={menu.openFrom} />
      {menu.at === null ? null : <PointMenu label={`Options for ${project.name}`} items={items} at={menu.at} close={menu.close} />}
    </div>
  </div>;
}

function Arrow({ sort: { order } }: { sort: Sort }) {
  return <Icon name={order === "ascending" ? "chevronUp" : "chevronDown"} size={12} />;
}

function Heads({ sort, choose }: { sort: Sort; choose: (by: Column) => void }) {
  return <div role="row" className="pj-head">
    {COLUMNS.map(({ by, label }) => <span key={by} role="columnheader" aria-sort={sort.by === by ? sort.order : "none"}>
      <button type="button" className="pj-sort-by" onClick={() => choose(by)}>{label}<Arrow sort={sort.by === by ? sort : sortedBy(sort, by)} /></button>
    </span>)}
    <span role="columnheader"><span className="sr-only">Options</span></span>
  </div>;
}

function SortMenu({ sort, choose }: { sort: Sort; choose: (by: Column) => void }) {
  const label = COLUMNS.find(({ by }) => by === sort.by)?.label ?? "";
  return <div className="pj-sort"><Menu label="Sort by" triggerLabel={`Sorted by ${label}, ${sort.order}`} triggerClassName="pj-sort-by" trigger={<>{label}<Arrow sort={sort} /></>}
    items={COLUMNS.map((column) => ({ label: column.label, current: column.by === sort.by, lead: <span className="pj-sort-mark">{column.by === sort.by ? <Arrow sort={sort} /> : null}</span>, onSelect: () => choose(column.by) }))} /></div>;
}

export function ProjectsPage({ frame, folder: asked }: { frame: Frame; folder?: string | undefined }) {
  const { state } = frame;
  const now = useNow();
  const character = state.character ?? "";
  const pinned = usePinnedProjects(character);
  const menu = useProjectMenu(state, navigate);
  const folderMenu = useFolderMenu(state);
  const foldersKept = usePinnedFolders(character);
  const [adding, setAdding] = useState(false);
  const ready = state.status === "ready";
  const wakes = wakesOf(state);
  const [storedSort, storeSort] = useStoredText(PROJECT_SORT_KEY, () => "");
  const sort = parseSort(storedSort);
  const sortBy = (by: Column) => storeSort(sortText(sortedBy(sort, by)));
  const lines = sortLines(projectLines(state.projects, state.threads, state.reminders), sort, wakes, now);
  const inFolder = (name: string) => lines.filter(({ project }) => project.folder !== undefined && folderKey(project.folder) === folderKey(name));
  const folders = folderNames(liveProjects(state.projects));
  const folder = asked === undefined ? undefined : folders.find((name) => folderKey(name) === folderKey(asked));
  const kept = folder !== undefined && foldersKept.includes(folderKey(folder));
  const shown = folder === undefined ? lines : inFolder(folder);
  const chips = useRef<HTMLDivElement>(null);
  useEffect(() => { chips.current?.querySelector("[aria-pressed='true']")?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [folder]);
  const running = runningIn(state.running, state.character);
  const archived = state.projects.filter((project) => project.archived !== undefined).length;
  const choose = (name?: string) => replaceRoute(name === undefined ? { view: "projects" } : { view: "projects", folder: name });
  const chip = (name: string | undefined, count: number) => <button key={name ?? ""} type="button" className="pj-chip" aria-pressed={folder === name} onClick={() => choose(name)}>{name ?? "All"} <span className="pj-count">{String(count)}</span></button>;
  return <Page frame={frame} label="Projects" crumbs={[{ label: "Projects" }]}>
    <PageTitle icon="folder" title="Projects" action={<button type="button" className="button primary" disabled={!ready} onClick={() => setAdding(true)}>New project</button>}>
      {shown.length === 0 ? "Threads in a project share its instructions, files and model." : projectsSummary(shown)}
    </PageTitle>
    {folders.length === 0 ? null : <div className="pj-folders">
      <div className="pj-chips" role="group" aria-label="Folders" ref={chips}>
        {chip(undefined, lines.length)}
        {folders.map((name) => chip(name, inFolder(name).length))}
      </div>
      {folder === undefined ? null : <div className="pj-chip-actions">
        <IconButton icon="pin" size={16} className="pj-pin" label={kept ? `Unpin folder ${folder}` : `Pin folder ${folder} to the sidebar`} aria-pressed={kept} onClick={() => pinnedFolders.set(character, folderKey(folder), !kept)} />
        <Menu label={`Options for folder ${folder}`} items={folderMenu.items(folder)} />
      </div>}
    </div>}
    {shown.length === 0 ? <p className="pg-card pg-empty">{lines.length === 0 && !ready ? "Loading…" : "No projects yet."}</p> : <div className="pj-table">
      {shown.length === 1 ? null : <SortMenu sort={sort} choose={sortBy} />}
      <div role="table" aria-label="Projects">
        <Heads sort={sort} choose={sortBy} />
        <div role="rowgroup" className="pg-card pj-rows">
          {shown.map((line) => {
            const { id } = line.project;
            const on = pinned.includes(id);
            return <Row key={id} line={line} wakes={wakes} now={now} doing={foremost([...line.heard, ...line.quiet].map((thread) => running.get(thread.id)))}
              pinned={on} items={menu.items(line.project)} pin={() => pinnedProjects.set(character, id, !on)} />;
          })}
        </div>
      </div>
    </div>}
    {archived === 0 ? null : <p className="pg-aside"><button type="button" className="link-button" onClick={() => navigate({ view: "archived" })}>{counted(archived, "archived project")}</button></p>}
    {menu.dialog}
    {folderMenu.dialog}
    {adding ? <ProjectDialog state={state} folder={folder} folders={folderNames(state.projects)} close={() => setAdding(false)} /> : null}
  </Page>;
}
