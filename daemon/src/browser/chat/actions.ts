import type { ThreadView, WorkspaceRewind } from "../../protocol/operations.ts";
import type { Message } from "../../protocol/types.ts";
import { workspaceNote } from "./workspace_note.ts";
import { toasts } from "../ui/toast.tsx";
import { conversation, errorText, streamReplies, workspace } from "../app/state.ts";
import { threadLabel } from "../sidebar/order.ts";
import { swipeState } from "./transcript.ts";

export async function swipe(message: Message, direction: "prev" | "next", last: boolean): Promise<void> {
  const state = swipeState(message);
  if (direction === "prev" && !state.canPrevious) return;
  if (direction === "next" && state.atLast) {
    if (last) await conversation.regenerate({}, streamReplies());
    return;
  }
  showWorkspaceNote((await workspace.actions.run("alt", { ref: message.msg_id, direction })).workspace);
}

export function showWorkspaceNote(rewind: WorkspaceRewind | undefined): void {
  const note = workspaceNote(rewind);
  if (note !== undefined) toasts.show(note);
}

export async function pinThread(thread: Pick<ThreadView, "id">, pinned: boolean): Promise<boolean> {
  try {
    workspace.applyThreadListing(await workspace.actions.run("thread_pin", { name: thread.id, pinned }));
    return true;
  } catch (error) {
    await workspace.refreshThreads();
    toasts.show(errorText(error), "error");
    return false;
  }
}

export async function hideThread(thread: Pick<ThreadView, "id" | "label" | "auto_label">, hidden: boolean): Promise<void> {
  try {
    workspace.applyThreadListing(await workspace.actions.run("thread_hide", { name: thread.id, hidden }));
    if (hidden) toasts.show(`Moved “${threadLabel(thread)}” to Hidden`);
  } catch (error) {
    await workspace.refreshThreads();
    toasts.show(errorText(error), "error");
  }
}

export async function moveThread(thread: Pick<ThreadView, "id">, project: string | null): Promise<void> {
  workspace.applyThreadListing(await workspace.actions.run("thread_project", { name: thread.id, project }));
}

export async function unarchiveThread(thread: ThreadView): Promise<void> {
  const project = workspace.getSnapshot().projects.find((each) => each.id === thread.project);
  try {
    const listing = await workspace.actions.run("unarchive_thread", { name: thread.id });
    workspace.applyThreadListing(listing);
    if (project?.archived !== undefined) toasts.show(`Unarchived “${threadLabel(thread)}” and its project, ${project.name}`);
    const name = thread.archived_name;
    const open = workspace.getSnapshot().thread === thread.id;
    if (name !== undefined && open && !listing.threads.some((each) => each.id === thread.id)) await workspace.openThread(name);
  } catch (error) {
    await workspace.refreshThreads();
    toasts.show(errorText(error), "error");
  }
}

export async function markWaiting(thread: Pick<ThreadView, "id">): Promise<void> {
  try {
    await workspace.actions.run("mark_thread_later", { name: thread.id });
    toasts.show("Marked as waiting for you");
  } catch (error) {
    toasts.show(errorText(error), "error");
  }
}

export async function markDone(thread: Pick<ThreadView, "id">): Promise<boolean> {
  try {
    workspace.noteThreadDone(thread.id);
    await workspace.actions.run("mark_thread_read", { name: thread.id, done: true });
    return true;
  } catch (error) {
    await workspace.refreshThreads();
    toasts.show(errorText(error), "error");
    return false;
  }
}
