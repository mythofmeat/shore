import { useRef, useState } from "react";
import type { ThreadView } from "../../protocol/operations.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { conversation, workspace } from "../app/state.ts";
import { useOperation } from "../settings/shared.tsx";
import { ThreadPromptDialog } from "./thread_prompt.tsx";
import { threadLabel } from "../sidebar/order.ts";
import { namedThread } from "../../util/thread_names.ts";
import type { ThreadDialogRequest } from "../app/intents.ts";
import { moveThread } from "./actions.ts";
import { Form, useSubmit } from "./dialogs.tsx";
import { ModelPicker, shortModel, threadProject } from "./models.tsx";

async function saveThreadSettings(thread: ThreadView, values: { label: string; model: string | null }): Promise<undefined> {
  const name = thread.id;
  const label = values.label.trim();
  if (label !== (thread.label ?? "")) await workspace.actions.run("thread_label", { name, label: label === "" ? null : label });
  if (values.model !== (thread.chat_model ?? null)) await workspace.actions.run("thread_model", { name, model: values.model });
  await workspace.refreshThreads();
  return undefined;
}

function ThreadSettingsDialog({ state, thread, close }: { state: ChromeSnapshot; thread: ThreadView; close: () => void }) {
  const { busy, error, run } = useSubmit(close);
  const [label, setLabel] = useState(thread.label ?? "");
  const [model, setModel] = useState<string | null>(thread.chat_model ?? null);
  const [picking, setPicking] = useState(false);
  const [viewing, setViewing] = useState(false);
  const prompt = useOperation(state, "thread_prompt", { name: thread.id }, [], true);
  const character = state.character ?? "The character";
  const project = threadProject(state.projects, thread);
  const inherited = project?.chat_model === undefined ? `${character}’s default` : `${project.name}’s model, ${shortModel(project.chat_model)}`;
  return <Form title="Thread settings" close={close} busy={busy} error={error} action="Save" submit={() => run(async () => await saveThreadSettings(thread, { label, model }))}>
    <label className="field"><span>Label</span><input className="input" data-autofocus value={label} placeholder={thread.id} onChange={(event) => setLabel(event.target.value)} /></label>
    <p className="form-hint">Leave empty to use the thread ID (“{thread.id}”).</p>
    <div className="field">
      <span>Model</span>
      <button type="button" className="button thread-model" aria-label={`Model: ${model ?? inherited}. Change model`} onClick={() => setPicking(true)}><span className="mono">{model === null ? inherited : shortModel(model)}</span></button>
    </div>
    <div className="pin-actions"><button type="button" className="button" disabled={prompt.data === undefined} onClick={() => setViewing(true)}>System prompt…</button></div>
    {picking ? <ModelPicker state={state} close={() => setPicking(false)} target={{ kind: "thread", id: thread.id }} scopes={false} current={model} pick={setModel} /> : null}
    {viewing && prompt.data !== undefined ? <ThreadPromptDialog label={threadLabel(thread)} view={prompt.data} replying={conversation.activeIn({ character: state.character, thread: thread.id })} close={() => setViewing(false)} refresh={async () => {
      await workspace.actions.run("thread_prompt_refresh", { name: thread.id });
      await prompt.reload();
    }} /> : null}
  </Form>;
}

function RenameDialog({ thread, close }: { thread: ThreadView; close: () => void }) {
  const { busy, error, run } = useSubmit(close);
  const [label, setLabel] = useState(threadLabel(thread));
  const [auto, setAuto] = useState(thread.label === undefined || thread.auto_label === true);
  const field = useRef<HTMLInputElement>(null);
  const choose = (next: boolean, box: HTMLInputElement) => {
    setAuto(next);
    if (next) box.focus();
    else requestAnimationFrame(() => { field.current?.focus(); field.current?.select(); });
  };
  return <Form title="Rename thread" close={close} busy={busy} error={error} action="Rename" submit={() => run(async () => {
    const trimmed = label.trim();
    workspace.applyThreadListing(await workspace.actions.run("thread_label", auto ? { name: thread.id, auto: true } : { name: thread.id, label: trimmed === "" ? null : trimmed }));
    return undefined;
  })}>
    <label className="field"><span>Name</span><input ref={field} className="input" data-autofocus={auto ? undefined : true} disabled={auto} value={label} placeholder={thread.id} onChange={(event) => setLabel(event.target.value)} /></label>
    <label className="check"><input type="checkbox" checked={auto} onChange={(event) => choose(event.target.checked, event.currentTarget)}
      onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} />Auto-generate title</label>
    {auto ? <p className="form-hint">Generate a title from recent messages using the thread’s model.</p> : null}
  </Form>;
}

function MoveDialog({ state, thread, close }: { state: ChromeSnapshot; thread: ThreadView; close: () => void }) {
  const { busy, error, run } = useSubmit(close);
  const [project, setProject] = useState(thread.project ?? "");
  const live = state.projects.filter((each) => each.archived === undefined || each.id === thread.project);
  return <Form title={`Move “${threadLabel(thread)}”`} close={close} busy={busy} error={error} action="Move" disabled={project === (thread.project ?? "")} submit={() => run(async () => {
    await moveThread(thread, project === "" ? null : project);
    const name = state.projects.find((each) => each.id === project)?.name;
    return name === undefined ? "Removed from project" : `Moved to ${name}`;
  })}>
    <label className="field"><span>Project</span><select className="select" data-autofocus value={project} onChange={(event) => setProject(event.target.value)}>
      <option value="">No project</option>
      {live.map((each) => <option key={each.id} value={each.id}>{each.name}</option>)}
    </select></label>
    <p className="form-hint">Project instructions and pinned files apply to all threads in this project starting on the next message.</p>
  </Form>;
}

function ForkDialog({ thread, taken, close }: { thread: ThreadView; taken: readonly string[]; close: () => void }) {
  const { busy, error, run } = useSubmit(close);
  const [name, setName] = useState("");
  const [turns, setTurns] = useState("");
  return <Form title={`Fork “${threadLabel(thread)}”`} close={close} busy={busy} error={error} action="Fork" disabled={name.trim() === "" || (turns !== "" && !(Number(turns) >= 1))} submit={() => run(async () => {
    const named = namedThread(name, taken);
    const result = await workspace.actions.run("fork_thread", { name: named.id, from: thread.id, ...(turns === "" ? {} : { turns: Number(turns) }) });
    if (named.label !== undefined) await workspace.actions.run("thread_label", { name: result.fork.thread, label: named.label });
    await workspace.openThread(result.fork.thread);
    return `Forked ${String(result.fork.turns)} turns into “${named.label ?? result.fork.thread}”`;
  })}>
    <label className="field"><span>Name</span><input className="input" data-autofocus value={name} onChange={(event) => setName(event.target.value)} /></label>
    <label className="field"><span>Keep only the last N turns <span className="muted">(optional)</span></span><input className="input" inputMode="numeric" placeholder="All turns" value={turns} onChange={(event) => setTurns(event.target.value.replace(/\D/g, ""))} /></label>
  </Form>;
}

function ArchiveDialog({ state, thread, close }: { state: ChromeSnapshot; thread: ThreadView; close: () => void }) {
  const { busy, error, run } = useSubmit(close);
  const [exclude, setExclude] = useState(false);
  const label = threadLabel(thread);
  const character = state.character ?? "The character";
  return <Form title={`Archive “${label}”?`} close={close} busy={busy} error={error} action={exclude ? "Archive and exclude" : "Archive"} danger submit={() => run(async () => {
    await workspace.actions.run("archive_thread", exclude ? { name: thread.id, exclude: true } : { name: thread.id });
    await workspace.refreshThreads();
    return exclude ? `Archived “${label}” and excluded from search` : `Archived “${label}”`;
  })}>
    <p className="form-text">
      {thread.id === state.thread ? "This thread will move to Archived and Shore will switch to your most recently active thread." : "This thread will move to Archived."}{" "}
      {exclude
        ? `${character} will no longer see it in its overview, and its segments will be excluded from search.`
        : `${character} will no longer see it in its overview, though its messages remain searchable.`}
    </p>
    <label className="check"><input type="checkbox" checked={exclude} onChange={(event) => setExclude(event.target.checked)}
      onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} />Exclude from character search</label>
  </Form>;
}

export function ThreadDialogs({ state, request, close }: { state: ChromeSnapshot; request: ThreadDialogRequest; close: () => void }) {
  const thread = state.threads.find((item) => item.id === request.thread);
  if (thread === undefined) return null;
  switch (request.kind) {
    case "settings": return <ThreadSettingsDialog state={state} thread={thread} close={close} />;
    case "fork": return <ForkDialog thread={thread} taken={state.threads.map((each) => each.id)} close={close} />;
    case "archive": return <ArchiveDialog state={state} thread={thread} close={close} />;
    case "rename": return <RenameDialog thread={thread} close={close} />;
    case "move": return <MoveDialog state={state} thread={thread} close={close} />;
  }
}
