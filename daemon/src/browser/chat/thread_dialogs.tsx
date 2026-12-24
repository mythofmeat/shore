import { useState } from "react";
import type { ThreadView } from "../../protocol/operations.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { navigate } from "../app/route.ts";
import { conversation, workspace } from "../app/state.ts";
import { ProjectDialog } from "../pages/ProjectPage.tsx";
import { useOperation } from "../settings/shared.tsx";
import { ThreadPromptDialog } from "./thread_prompt.tsx";
import { folderNames, readOnlyThread, threadLabel } from "../sidebar/order.ts";
import { counted, listed } from "../ui/words.ts";
import { namedThread } from "../../util/thread_names.ts";
import type { ThreadDialogRequest } from "../app/intents.ts";
import { unselect } from "../app/selection.ts";
import { moveThread } from "./actions.ts";
import { Form, useSubmit } from "./dialogs.tsx";
import { ModelPicker, shortModel, threadProject, withEffort, type ModelChoice } from "./models.tsx";

async function saveThread(thread: ThreadView, typed: string | null, { model, effort }: ModelChoice): Promise<undefined> {
  const name = thread.id;
  if (typed === null) await workspace.actions.run("thread_label", { name, auto: true });
  else {
    const label = typed.trim();
    if (label !== (thread.label ?? "")) await workspace.actions.run("thread_label", { name, label: label === "" ? null : label });
  }
  if (model !== (thread.chat_model ?? null) || effort !== (thread.reasoning_effort ?? null)) await workspace.actions.run("thread_model", { name, model, effort });
  await workspace.refreshThreads();
  return undefined;
}

function EditDialog({ state, thread, close }: { state: ChromeSnapshot; thread: ThreadView; close: () => void }) {
  const { busy, error, run } = useSubmit(close);
  const [label, setLabel] = useState(thread.label ?? "");
  const [choice, setChoice] = useState<ModelChoice>({ model: thread.chat_model ?? null, effort: thread.reasoning_effort ?? null });
  const [picking, setPicking] = useState(false);
  const [viewing, setViewing] = useState(false);
  const prompt = useOperation(state, "thread_prompt", { name: thread.id }, [], true);
  const character = state.character ?? "The character";
  const unnamed = threadLabel({ ...thread, label: "", auto_label: false });
  const project = threadProject(state.projects, thread);
  const inherited = project?.chat_model === undefined ? `${character}’s default` : `${project.name}’s model, ${shortModel(project.chat_model)}`;
  const runs = (name: (model: string) => string) => withEffort(choice.model === null ? inherited : name(choice.model), choice.effort);
  return <Form title="Edit thread" close={close} busy={busy} error={error} action="Save" submit={() => run(async () => await saveThread(thread, label, choice))}>
    <label className="field"><span>Name</span><input className="input" data-autofocus value={label} placeholder={unnamed} onChange={(event) => setLabel(event.target.value)} onFocus={(event) => event.currentTarget.select()} /></label>
    <p className="form-hint">Leave empty to use {unnamed === thread.id ? "the thread ID" : "the reminder’s note"} (“{unnamed}”).</p>
    <div className="pin-actions"><button type="button" className="button" disabled={busy} onClick={() => run(async () => await saveThread(thread, null, choice))}>Auto-generate title</button></div>
    <div className="field">
      <span>Model</span>
      <button type="button" className="button thread-model" aria-label={`Model: ${runs((model) => model)}. Change model`} onClick={() => setPicking(true)}><span className="mono">{runs(shortModel)}</span></button>
    </div>
    <div className="pin-actions"><button type="button" className="button" disabled={prompt.data === undefined} onClick={() => setViewing(true)}>System prompt…</button></div>
    {picking ? <ModelPicker state={state} close={() => setPicking(false)} target={{ kind: "thread", id: thread.id }} scopes={false} current={choice} pick={setChoice} /> : null}
    {viewing && prompt.data !== undefined ? <ThreadPromptDialog label={threadLabel(thread)} view={prompt.data} replying={conversation.activeIn({ character: state.character, thread: thread.id })} close={() => setViewing(false)} refresh={async () => {
      await workspace.actions.run("thread_prompt_refresh", { name: thread.id });
      await prompt.reload();
    }} /> : null}
  </Form>;
}

function MoveDialog({ state, thread, close }: { state: ChromeSnapshot; thread: ThreadView; close: () => void }) {
  const { busy, error, run } = useSubmit(close);
  const [project, setProject] = useState(thread.project ?? "");
  const [making, setMaking] = useState(false);
  const live = state.projects.filter((each) => each.archived === undefined || each.id === thread.project);
  return <><Form title={`Move “${threadLabel(thread)}”`} close={close} busy={busy} error={error} action="Move" disabled={project === (thread.project ?? "")} submit={() => run(async () => {
    await moveThread(thread, project === "" ? null : project);
    const name = state.projects.find((each) => each.id === project)?.name;
    return name === undefined ? "Removed from project" : `Moved to ${name}`;
  })}>
    <label className="field"><span>Project</span><select className="select" data-autofocus value={project} onChange={(event) => setProject(event.target.value)}>
      <option value="">No project</option>
      {live.map((each) => <option key={each.id} value={each.id}>{each.name}</option>)}
    </select></label>
    <button type="button" className="link-button" onClick={() => setMaking(true)}>New project…</button>
    <p className="form-hint">Project instructions and pinned files apply to all threads in this project starting on the next message.</p>
  </Form>
  {making ? <ProjectDialog state={state} folders={folderNames(state.projects)} made={setProject} close={() => setMaking(false)} /> : null}</>;
}

function ForkDialog({ thread, taken, close }: { thread: ThreadView; taken: readonly string[]; close: () => void }) {
  const { busy, error, run } = useSubmit(close);
  const [name, setName] = useState("");
  const [turns, setTurns] = useState("");
  const usual = `${threadLabel(thread)} (fork)`;
  return <Form title={`Fork “${threadLabel(thread)}”`} close={close} busy={busy} error={error} action="Fork" disabled={turns !== "" && !(Number(turns) >= 1)} submit={() => run(async () => {
    const named = namedThread(name.trim() === "" ? usual : name, taken);
    const result = await workspace.actions.run("fork_thread", { name: named.id, from: thread.id, ...(turns === "" ? {} : { turns: Number(turns) }) });
    if (named.label !== undefined) await workspace.actions.run("thread_label", { name: result.fork.thread, label: named.label });
    navigate({ view: "chat" });
    await workspace.openThread(result.fork.thread);
    return `Forked ${String(result.fork.turns)} turns into “${named.label ?? result.fork.thread}”`;
  })}>
    <label className="field"><span>Name <span className="muted">(optional)</span></span><input className="input" data-autofocus placeholder={usual} value={name} onChange={(event) => setName(event.target.value)} /></label>
    <label className="field"><span>Keep only the last N turns <span className="muted">(optional)</span></span><input className="input" inputMode="numeric" placeholder="All turns" value={turns} onChange={(event) => setTurns(event.target.value.replace(/\D/g, ""))} /></label>
  </Form>;
}

const MOST_NAMED = 5;

function archiving(threads: readonly ThreadView[]): { what: string; subject: string; it: string; its: string } {
  const names = threads.map((thread) => `“${threadLabel(thread)}”`);
  if (names.length === 1) return { what: names.join(""), subject: "This thread", it: "it", its: "its" };
  const named = names.length <= MOST_NAMED ? names : [...names.slice(0, MOST_NAMED - 1), `${String(names.length - MOST_NAMED + 1)} more`];
  return { what: counted(names.length, "thread"), subject: listed(named), it: "them", its: "their" };
}

function ArchiveDialog({ state, threads, close }: { state: ChromeSnapshot; threads: readonly ThreadView[]; close: () => void }) {
  const { busy, error, run } = useSubmit(close);
  const [exclude, setExclude] = useState(false);
  const { what, subject, it, its } = archiving(threads);
  const character = state.character ?? "The character";
  return <Form title={`Archive ${what}?`} close={close} busy={busy} error={error} action={exclude ? "Archive and exclude" : "Archive"} danger submit={() => run(async () => {
    const name = threads.map((thread) => thread.id);
    try {
      await workspace.actions.run("archive_thread", exclude ? { name, exclude: true } : { name });
      unselect(name);
    } finally {
      await workspace.refreshThreads();
    }
    return `Archived ${what}${exclude ? " and excluded from search" : ""}`;
  })}>
    <p className="form-text">
      {`${subject} will move to Archived${threads.some((thread) => thread.id === state.thread) ? " and Shore will switch to your most recently active thread" : ""}. `}
      {`${character} will no longer see ${it} in its overview, ${exclude ? `and ${its} segments will be excluded from search` : `though ${its} messages remain searchable`}.`}
    </p>
    <label className="check"><input type="checkbox" checked={exclude} onChange={(event) => setExclude(event.target.checked)}
      onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} />Exclude from character search</label>
  </Form>;
}

export function ThreadDialogs({ state, request, close }: { state: ChromeSnapshot; request: ThreadDialogRequest; close: () => void }) {
  const threads = request.threads.flatMap((id) => state.threads.find((item) => item.id === id) ?? []);
  const live = threads.filter((each) => !readOnlyThread(each));
  const [thread] = request.kind === "archive" ? live : threads;
  if (thread === undefined) return null;
  switch (request.kind) {
    case "edit": return <EditDialog state={state} thread={thread} close={close} />;
    case "fork": return <ForkDialog thread={thread} taken={state.threads.map((each) => each.id)} close={close} />;
    case "archive": return <ArchiveDialog state={state} threads={live} close={close} />;
    case "move": return <MoveDialog state={state} thread={thread} close={close} />;
  }
}
