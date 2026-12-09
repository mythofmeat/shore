import type { ThreadView, WorkspaceRewind } from "../../protocol/operations.ts";
import type { Message } from "../../protocol/types.ts";
import { workspaceNote } from "./workspace_note.ts";
import { toasts } from "../ui/toast.tsx";
import { conversation, errorText, streamReplies, workspace } from "../app/state.ts";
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

export async function holdThread(thread: Pick<ThreadView, "id">, onHold: boolean): Promise<void> {
  try {
    workspace.applyThreadListing(await workspace.actions.run("thread_hold", { name: thread.id, on_hold: onHold }));
  } catch (error) {
    await workspace.refreshThreads();
    toasts.show(errorText(error), "error");
  }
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

export async function favoriteThread(thread: Pick<ThreadView, "id">, favorite: boolean): Promise<void> {
  try {
    workspace.applyThreadListing(await workspace.actions.run("thread_favorite", { name: thread.id, favorite }));
  } catch (error) {
    await workspace.refreshThreads();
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
