import type { Workspace } from "../workspace.ts";

export class ReadMarks {
  #sent = "";
  #held: string | undefined;
  constructor(readonly workspace: Workspace, readonly focused: () => boolean) {}
  hold = (character: string, thread: string): void => {
    this.#held = JSON.stringify([character, thread]);
    this.#sent = "";
  };
  release = (): void => { this.#held = undefined; };
  check = (): void => {
    const state = this.workspace.getSnapshot();
    if (state.status !== "ready") { this.#sent = ""; return; }
    if (this.#held !== undefined && this.#held !== JSON.stringify([state.character, state.thread])) this.#held = undefined;
    if (this.#held !== undefined || state.character === null || state.thread === null || state.segmentView !== null || !this.focused()) return;
    if ((state.threads.find((thread) => thread.id === state.thread)?.unread ?? 0) === 0) return;
    const through = state.messages.at(-1)?.timestamp;
    if (through === undefined) return;
    const key = JSON.stringify([state.character, state.thread, through]);
    if (key === this.#sent) return;
    this.#sent = key;
    void this.workspace.actions.run("mark_thread_read", { name: state.thread, through }).catch(() => {});
  };
}
