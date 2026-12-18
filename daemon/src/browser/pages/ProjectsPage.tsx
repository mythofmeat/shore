import { useState } from "react";
import type { ProjectView, ReminderView, ThreadView } from "../../protocol/operations.ts";
import { navigate, replaceRoute } from "../app/route.ts";
import { pinnedProjects, usePinnedProjects } from "../app/state.ts";
import { useAction } from "../settings/shared.tsx";
import { folderNames, foremost, liveProjects, runningIn, threadsInProject, waitingOf, type Doing } from "../sidebar/order.ts";
import { useProjectMenu } from "../sidebar/project_menu.tsx";
import { useRowMenu } from "../sidebar/row_menu.ts";
import { rowTime, useNow } from "../sidebar/row_time.ts";
import { Working } from "../sidebar/ThreadRow.tsx";
import { IconButton, Menu, PointMenu, type MenuItem } from "../ui/controls.tsx";
import { useWindowFocused } from "../ui/hooks.ts";
import { Icon } from "../ui/icons.tsx";
import { counted, listed, sentenceCase } from "../ui/words.ts";
import { everyWords } from "./ActivityPage.tsx";
import { Page, PageTitle, shortDay, type Frame } from "./Page.tsx";
import { ProjectDialog } from "./ProjectPage.tsx";
import { removeFolder, RenameFolderDialog } from "./project_dialogs.tsx";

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

export function backgroundWords(reminders: readonly ReminderView[], now: number): string | undefined {
  const words = [...new Set(reminders.map((reminder) => everyWords(reminder.every) ?? `once on ${shortDay(reminder.at, now)}`))];
  if (words.length === 0) return undefined;
  return sentenceCase(listed(words.length <= 2 ? words : [...words.slice(0, 2), `${String(words.length - 2)} more`]));
}

function Row({ line: { project, heard, quiet, reminders, last }, now, waiting, doing, pinned, items, pin }: {
  line: ProjectLine; now: number; waiting: number; doing: Doing | undefined; pinned: boolean; items: readonly MenuItem[]; pin: () => void;
}) {
  const menu = useRowMenu();
  const threads = heard.length === 0 ? [] : [counted(heard.length, "thread")];
  const behind = [backgroundWords(reminders, now) ?? [], quiet.length === 0 ? [] : counted(quiet.length, "quiet wake")].flat();
  const meta = [...(waiting === 0 ? threads : []), ...behind];
  const when = last === undefined ? { text: "Never", title: "No messages yet" } : rowTime(last, now);
  return <div role="row" className={`pj-row ${menu.at === null ? "" : "menu-open"}`} {...menu.handlers}>
    <div role="cell" className="pj-project">
      <button type="button" data-row className="pj-open" title={when.title} onClick={() => { if (!menu.swallowClick()) navigate({ view: "project", id: project.id }); }}>
        <Icon name="folder" size={16} />
        <span className="pj-words">
          <span className="pj-name">{project.name}</span>
          {project.folder === undefined ? null : <span className="pj-folder">{project.folder}</span>}
          <span className="pj-meta">{waiting === 0 ? null : <span className="pj-waiting">{`${String(waiting)} waiting`}</span>}{[...(waiting === 0 ? [] : [""]), ...meta].join(" · ") || (waiting === 0 ? "Idle" : "")}</span>
        </span>
        <Working says={doing} />
      </button>
    </div>
    <div role="cell" className="pj-cell">{threads.length === 0 ? <span className="pj-none">None</span> : threads}{waiting === 0 ? null : <> <span className="pj-waiting">{`${String(waiting)} waiting`}</span></>}</div>
    <div role="cell" className="pj-cell">{behind.length === 0 ? <span className="pj-none">Nothing set</span> : behind.map((words, index) => <span key={words} className={index === 0 ? "pj-first" : "pj-second"}>{words}</span>)}</div>
    <div role="cell" className="pj-when">{when.text}</div>
    <div role="cell" className="pj-actions">
      <IconButton icon="pin" size={16} className="pj-pin" label={pinned ? `Unpin ${project.name}` : `Pin ${project.name} to the sidebar`} aria-pressed={pinned} onClick={pin} />
      <IconButton icon="more" size={16} label={`Options for ${project.name}`} aria-haspopup="menu" aria-expanded={menu.at !== null} onClick={menu.openFrom} />
      {menu.at === null ? null : <PointMenu label={`Options for ${project.name}`} items={items} at={menu.at} close={menu.close} />}
    </div>
  </div>;
}

export function ProjectsPage({ frame, folder: asked }: { frame: Frame; folder?: string | undefined }) {
  const { state } = frame;
  const now = useNow();
  const focused = useWindowFocused();
  const character = state.character ?? "";
  const pinned = usePinnedProjects(character);
  const menu = useProjectMenu(state, navigate);
  const { busy, run } = useAction();
  const [dialog, setDialog] = useState<"new" | "rename" | null>(null);
  const ready = state.status === "ready";
  const lines = projectLines(state.projects, state.threads, state.reminders);
  const inFolder = (name: string) => lines.filter(({ project }) => project.folder?.toLowerCase() === name.toLowerCase());
  const folders = folderNames(lines.map(({ project }) => project));
  const folder = folders.find((name) => name.toLowerCase() === asked?.toLowerCase());
  const shown = folder === undefined ? lines : inFolder(folder);
  const waiting = waitingOf(state.threads, state.thread, focused);
  const running = runningIn(state.running, state.character);
  const archived = state.projects.filter((project) => project.archived !== undefined).length;
  const choose = (name?: string) => replaceRoute(name === undefined ? { view: "projects" } : { view: "projects", folder: name });
  const chip = (name: string | undefined, count: number) => <button key={name ?? ""} type="button" className="pj-chip" aria-pressed={folder === name} onClick={() => choose(name)}>{name ?? "All"} <span className="pj-count">{String(count)}</span></button>;
  return <Page frame={frame} label="Projects" crumbs={[{ label: "Projects" }]}>
    <PageTitle icon="folder" title="Projects" action={<button type="button" className="button primary" disabled={!ready} onClick={() => setDialog("new")}>New project</button>}>
      {shown.length === 0 ? "Threads in a project share its instructions, files and model." : projectsSummary(shown)}
    </PageTitle>
    {folders.length === 0 ? null : <div className="pj-chips" role="group" aria-label="Folders">
      {chip(undefined, lines.length)}
      {folders.map((name) => chip(name, inFolder(name).length))}
      {folder === undefined ? null : <Menu label={`Options for folder ${folder}`} items={[
        { label: "New project here…", icon: "plus", onSelect: () => setDialog("new"), disabled: !ready },
        { label: "Rename folder…", icon: "edit", onSelect: () => setDialog("rename"), disabled: !ready },
        "separator",
        { label: "Remove folder", icon: "close", onSelect: () => void run(async () => { const said = await removeFolder(folder, shown.length); choose(); return said; }), disabled: !ready || busy },
      ]} />}
    </div>}
    {shown.length === 0 ? <p className="pg-card pg-empty">{lines.length === 0 && !ready ? "Loading…" : "No projects yet."}</p> : <div role="table" aria-label="Projects" className="pj-table">
      <div role="row" className="pj-head">
        <span role="columnheader">Project</span><span role="columnheader">Threads</span><span role="columnheader">In the background</span><span role="columnheader">Last active</span><span role="columnheader"><span className="sr-only">Options</span></span>
      </div>
      <div role="rowgroup" className="pg-card pj-rows">
        {shown.map((line) => {
          const { id } = line.project;
          const on = pinned.includes(id);
          return <Row key={id} line={line} now={now} waiting={line.heard.filter((thread) => waiting.includes(thread)).length} doing={foremost([...line.heard, ...line.quiet].map((thread) => running.get(thread.id)))}
            pinned={on} items={menu.items(line.project)} pin={() => pinnedProjects.set(character, id, !on)} />;
        })}
      </div>
    </div>}
    {archived === 0 ? null : <p className="pg-aside"><button type="button" className="link-button" onClick={() => navigate({ view: "archived" })}>{counted(archived, "archived project")}</button></p>}
    {menu.dialog}
    {dialog === "new" ? <ProjectDialog state={state} folder={folder} folders={folderNames(state.projects)} close={() => setDialog(null)} /> : null}
    {dialog === "rename" && folder !== undefined ? <RenameFolderDialog folder={folder} renamed={choose} close={() => setDialog(null)} /> : null}
  </Page>;
}
