import type { ThreadView, WorkspaceRewind } from "../../protocol/operations.ts";
import type { Message } from "../../protocol/types.ts";
import { workspaceNote } from "./workspace_note.ts";
import { toasts } from "../ui/toast.tsx";
import { conversation, errorText, readMarks, streamReplies, workspace } from "../app/state.ts";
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

export async function makeHome(thread: Pick<ThreadView, "id" | "label">): Promise<void> {
  try {
    workspace.noteHomeThread(thread.id);
    await workspace.actions.run("thread_home", { name: thread.id });
    await workspace.refreshThreads();
    toasts.show(`“${thread.label ?? thread.id}” is now the home thread`);
  } catch (error) {
    await workspace.refreshThreads();
    toasts.show(errorText(error), "error");
  }
}

export async function pinThread(thread: Pick<ThreadView, "id">, pinned: boolean): Promise<void> {
  try {
    workspace.applyThreadListing(await workspace.actions.run("thread_pin", { name: thread.id, pinned }));
  } catch (error) {
    await workspace.refreshThreads();
    toasts.show(errorText(error), "error");
  }
}

export async function moveThread(thread: Pick<ThreadView, "id">, project: string | null): Promise<void> {
  workspace.applyThreadListing(await workspace.actions.run("thread_project", { name: thread.id, project }));
}

export async function unarchiveThread(thread: Pick<ThreadView, "id" | "archived_name">): Promise<void> {
  try {
    const listing = await workspace.actions.run("unarchive_thread", { name: thread.id });
    workspace.applyThreadListing(listing);
    const name = thread.archived_name;
    const open = workspace.getSnapshot().thread === thread.id;
    if (name !== undefined && open && !listing.threads.some((each) => each.id === thread.id)) await workspace.openThread(name);
  } catch (error) {
    await workspace.refreshThreads();
    toasts.show(errorText(error), "error");
  }
}

export async function markUnreadFrom(message: Pick<Message, "timestamp">): Promise<void> {
  const { character, thread } = workspace.getSnapshot();
  if (character === null || thread === null) return;
  readMarks.hold(character, thread);
  try {
    await workspace.actions.run("mark_thread_unread", { name: thread, from: message.timestamp });
    toasts.show("Marked unread until you come back to this thread");
  } catch (error) {
    readMarks.release();
    toasts.show(errorText(error), "error");
  }
}

export async function markRead(thread: Pick<ThreadView, "id">): Promise<void> {
  try {
    workspace.noteThreadRead(thread.id);
    await workspace.actions.run("mark_thread_read", { name: thread.id });
  } catch (error) {
    await workspace.refreshThreads();
    toasts.show(errorText(error), "error");
  }
}
