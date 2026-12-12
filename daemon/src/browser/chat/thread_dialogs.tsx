import { useState, type KeyboardEvent, type ReactNode } from "react";
import type { ThreadView } from "../../protocol/operations.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { conversation, workspace } from "../app/state.ts";
import { useOperation, type OperationState } from "../settings/shared.tsx";
import { PinsField, pinnedToast, SavedPins, ThreadPromptDialog, threadPinList } from "./thread_prompt.tsx";
import { WhenLongField } from "../sidebar/dialogs.tsx";
import { threadLabel } from "../sidebar/Sidebar.tsx";
import { namedThread } from "../sidebar/thread_names.ts";
import type { TagDialogRequest, ThreadDialogRequest } from "../app/intents.ts";
import { hasTag, tagsOf } from "../sidebar/order.ts";
import { Icon } from "../ui/icons.tsx";
import { Form, useSubmit } from "./dialogs.tsx";
import { ModelPicker, shortModel } from "./models.tsx";

async function saveThreadSettings(thread: ThreadView, values: { label: string; purpose: string; pins: string[]; locked: boolean; model: string | null; compaction: boolean }): Promise<string | undefined> {
  const name = thread.id;
  const label = values.label.trim();
  const purpose = values.purpose.trim();
  const pinned = values.pins.join("\n") === (thread.pins ?? []).join("\n") ? undefined : await workspace.actions.run("thread_pins", { name, pins: values.pins });
  if (label !== (thread.label ?? "")) await workspace.actions.run("thread_label", { name, label: label === "" ? null : label });
  if (purpose !== (thread.purpose ?? "")) await workspace.actions.run("thread_purpose", { name, purpose: purpose === "" ? null : purpose });
  if (values.locked !== (thread.locked === true)) await workspace.actions.run("thread_lock", { name, locked: values.locked });
  if (values.compaction !== thread.compaction) await workspace.actions.run("thread_compaction", { name, compaction: values.compaction });
  if (values.model !== (thread.chat_model ?? null)) await workspace.actions.run("thread_model", { name, model: values.model });
  await workspace.refreshThreads();
  const stored = pinned?.threads.find((item) => item.id === name);
  return stored === undefined ? undefined : pinnedToast(stored.pins ?? []);
}

function SavedPinsField({ prompt }: { prompt: OperationState<"thread_prompt"> }) {
  if (prompt.error !== "") return <p className="form-hint">The saved prompt files couldn’t be checked: {prompt.error}</p>;
  if (prompt.data === undefined) return <p className="form-hint">Checking the saved prompt files…</p>;
  if (prompt.data.pins.length === 0) return null;
  return <div className="field"><span>Saved prompt files, as the next message sends them</span><SavedPins pins={prompt.data.pins} /></div>;
}

function ScheduledPins({ pins, children }: { pins: readonly string[]; children: ReactNode }) {
  return <div className="field">
    <span>Prompt files</span>
    {pins.length === 0 ? null : <ul className="scheduled-pins mono">{pins.map((pin) => <li key={pin}>{pin}</li>)}</ul>}
    <p className="form-hint">{pins.length === 0 ? "None. " : ""}A scheduled conversation’s prompt files are its schedule’s <code>files</code>, read again for every wake. Change them in the schedule’s file.</p>
    <div className="pin-actions">{children}</div>
  </div>;
}

function ThreadSettingsDialog({ state, thread, close }: { state: ChromeSnapshot; thread: ThreadView; close: () => void }) {
  const { busy, error, run } = useSubmit(close);
  const [label, setLabel] = useState(thread.label ?? "");
  const [purpose, setPurpose] = useState(thread.purpose ?? "");
  const [pins, setPins] = useState((thread.pins ?? []).join("\n"));
  const [locked, setLocked] = useState(thread.locked === true);
  const [model, setModel] = useState<string | null>(thread.chat_model ?? null);
  const [compaction, setCompaction] = useState(thread.compaction);
  const [picking, setPicking] = useState(false);
  const [viewing, setViewing] = useState(false);
  const prompted = thread.wakes !== true;
  const scheduled = thread.feed === true;
  const prompt = useOperation(state, "thread_prompt", { name: thread.id }, [], prompted);
  const character = state.character ?? "The character";
  return <Form title="Thread settings" close={close} busy={busy} error={error} action="Save" submit={() => run(async () => await saveThreadSettings(thread, { label, purpose, pins: threadPinList(pins), locked, model, compaction }))}>
    <label className="field"><span>Label</span><input className="input" data-autofocus value={label} placeholder={thread.id} onChange={(event) => setLabel(event.target.value)} /></label>
    <p className="form-hint">Leave empty to show the thread’s name, “{thread.id}”.</p>
    {thread.home || !prompted ? null : <label className="field"><span>Purpose <span className="muted">(optional)</span></span><textarea className="input textarea" rows={2} value={purpose} onChange={(event) => setPurpose(event.target.value)} /></label>}
    {prompted ? <>
      {scheduled ? <ScheduledPins pins={thread.pins ?? []}>
        <button type="button" className="button" disabled={prompt.data === undefined} onClick={() => setViewing(true)}>View prompt…</button>
      </ScheduledPins> : <PinsField value={pins} change={setPins} note="optional" hint={`The character sees ${thread.home ? "these files" : "the purpose and these files"} in this thread’s prompt. One per line: a workspace path or [[link]], or a shell command after a ! whose output is shown instead.`}>
        <button type="button" className="button" disabled={prompt.data === undefined} onClick={() => setViewing(true)}>View prompt…</button>
      </PinsField>}
      <SavedPinsField prompt={prompt} />
    </> : null}
    <div className="field">
      <span>Model</span>
      <button type="button" className="button thread-model" aria-label={`Model: ${model ?? `${character}’s default`}. Change model`} onClick={() => setPicking(true)}><span className="mono">{model === null ? `${character}’s default` : shortModel(model)}</span></button>
    </div>
    {thread.wakes === true ? null : <WhenLongField compaction={compaction} setCompaction={setCompaction} />}
    <label className="check"><input type="checkbox" checked={locked} onChange={(event) => setLocked(event.target.checked)} />Lock the label, purpose, prompt files and tags</label>
    <p className="form-hint">Only you can change a locked thread’s label, purpose, prompt files and tags. {character} can still edit the files themselves.</p>
    {picking ? <ModelPicker state={state} close={() => setPicking(false)} target={{ kind: "thread", id: thread.id }} scopes={false} current={model} pick={setModel} /> : null}
    {viewing && prompt.data !== undefined ? <ThreadPromptDialog thread={thread} label={threadLabel(thread)} view={prompt.data} replying={conversation.activeIn({ character: state.character, thread: thread.id })} close={() => setViewing(false)} refresh={async () => {
      await workspace.actions.run("thread_prompt_refresh", { name: thread.id });
      await prompt.reload();
    }} /> : null}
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
    <label className="field"><span>Copy only the last turns <span className="muted">(optional)</span></span><input className="input" inputMode="numeric" placeholder="All turns" value={turns} onChange={(event) => setTurns(event.target.value.replace(/\D/g, ""))} /></label>
  </Form>;
}

function ArchiveDialog({ state, thread, close }: { state: ChromeSnapshot; thread: ThreadView; close: () => void }) {
  const { busy, error, run } = useSubmit(close);
  const label = threadLabel(thread);
  return <Form title={`Archive “${label}”?`} close={close} busy={busy} error={error} action="Archive" danger submit={() => run(async () => {
    await workspace.actions.run("archive_thread", { name: thread.id });
    await workspace.refreshThreads();
    return `Archived “${label}”`;
  })}>
    <p className="form-text">{thread.id === state.thread ? "The thread is removed from the sidebar and Shore switches to the home thread." : "The thread is removed from the sidebar."} Its messages stay searchable.</p>
  </Form>;
}

function TagsDialog({ state, thread, close }: { state: ChromeSnapshot; thread: ThreadView; close: () => void }) {
  const { busy, error, run } = useSubmit(close);
  const [tags, setTags] = useState<readonly string[]>(thread.tags ?? []);
  const [draft, setDraft] = useState("");
  const known = tagsOf(state.threads);
  const spelled = (raw: string) => known.find((tag) => tag.toLowerCase() === raw.toLowerCase()) ?? raw;
  const withTag = (raw: string) => raw === "" || tags.some((tag) => tag.toLowerCase() === raw.toLowerCase()) ? tags : [...tags, spelled(raw)];
  const offered = known.filter((tag) => !hasTag({ tags: [...tags] }, tag));
  const add = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter" || draft.trim() === "") return;
    event.preventDefault();
    setTags(withTag(draft.trim()));
    setDraft("");
  };
  return <Form title={`Tags for “${threadLabel(thread)}”`} close={close} busy={busy} error={error} action="Save" submit={() => run(async () => {
    workspace.applyThreadListing(await workspace.actions.run("thread_tags", { name: thread.id, tags: [...withTag(draft.trim())] }));
    return undefined;
  })}>
    <p className="form-hint">The thread list can show only the threads with one tag. {state.character ?? "The character"} sees the tags too, and can change them unless the thread is locked.</p>
    <div className="tag-list" role="list" aria-label="Its tags">
      {thread.on_hold === true ? <span className="tag-pill fixed" role="listitem" title="It comes off when you resume the thread"><Icon name="pause" size={12} />on hold</span> : null}
      {tags.map((tag) => <span key={tag} className="tag-pill" role="listitem">{tag}<button type="button" className="tag-remove" aria-label={`Remove ${tag}`} onClick={() => setTags(tags.filter((each) => each !== tag))}><Icon name="close" size={12} /></button></span>)}
      {tags.length === 0 && thread.on_hold !== true ? <span className="muted">No tags yet.</span> : null}
    </div>
    <label className="field"><span>Add a tag</span><input className="input" data-autofocus value={draft} placeholder="Type a tag and press Enter" onChange={(event) => setDraft(event.target.value)} onKeyDown={add} /></label>
    {offered.length === 0 ? null : <div className="tag-offers" role="group" aria-label="Tags other threads have">
      {offered.map((tag) => <button key={tag} type="button" className="chip" onClick={() => setTags(withTag(tag))}><Icon name="plus" size={12} />{tag}</button>)}
    </div>}
  </Form>;
}

export function TagDialogs({ request, close }: { request: TagDialogRequest; close: () => void }) {
  const { busy, error, run } = useSubmit(close);
  const [name, setName] = useState(request.tag);
  switch (request.kind) {
    case "rename": return <Form title={`Rename the tag “${request.tag}”`} close={close} busy={busy} error={error} action="Rename" disabled={name.trim() === ""} submit={() => run(async () => {
      workspace.applyThreadListing(await workspace.actions.run("thread_tag_rename", { name: request.tag, to: name.trim() }));
      return undefined;
    })}>
      <label className="field"><span>Name</span><input className="input" data-autofocus value={name} onChange={(event) => setName(event.target.value)} /></label>
      <p className="form-hint">Every thread with the tag gets the new name. Another tag’s name merges the two.</p>
    </Form>;
    case "delete": return <Form title={`Remove the tag “${request.tag}”?`} close={close} busy={busy} error={error} action="Remove" danger submit={() => run(async () => {
      workspace.applyThreadListing(await workspace.actions.run("thread_tag_delete", { name: request.tag }));
      return undefined;
    })}>
      <p className="form-text">It comes off every thread that has it. The threads themselves stay as they are.</p>
    </Form>;
  }
}

export function ThreadDialogs({ state, request, close }: { state: ChromeSnapshot; request: ThreadDialogRequest; close: () => void }) {
  const thread = state.threads.find((item) => item.id === request.thread);
  if (thread === undefined) return null;
  switch (request.kind) {
    case "settings": return <ThreadSettingsDialog state={state} thread={thread} close={close} />;
    case "fork": return <ForkDialog thread={thread} taken={state.threads.map((each) => each.id)} close={close} />;
    case "archive": return <ArchiveDialog state={state} thread={thread} close={close} />;
    case "tags": return <TagsDialog state={state} thread={thread} close={close} />;
  }
}
