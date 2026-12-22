import { afterEach } from "bun:test";

import { catalogue, connect, FakeSocket, FakeUpload, forgetKeptSettings, HISTORY, LISTING, type Answer } from "./daemon.ts";

export { HOLD } from "./daemon.ts";
import { acting, useDom } from "./dom.ts";

type State = typeof import("../../src/browser/app/state.ts");

export function useApp(url = "http://shore.test:7340/workspace/ada/story") {
  const lasting: (() => void)[] = [];
  const restores: (() => unknown)[] = [];
  let state: State | undefined;
  let answer: Answer = catalogue;
  useDom(url, {
    start: async () => {
      Object.assign(globalThis, { SHORE_WEB_CONTRACT: "c1", SHORE_WEB_PROTOCOL: 2 });
      state = await import("../../src/browser/app/state.ts");
      await connect(state.workspace.connection, lasting, (request) => answer(request));
    },
    stop: () => {
      state?.workspace.connection.stop();
      for (const restore of lasting.splice(0).reverse()) restore();
      for (const key of ["SHORE_WEB_CONTRACT", "SHORE_WEB_PROTOCOL"]) Reflect.deleteProperty(globalThis, key);
    },
  });
  const socket = (): FakeSocket => {
    const latest = FakeSocket.opened.at(-1);
    if (latest === undefined) throw new Error("the app is not connected");
    return latest;
  };
  const loaded = (): State => { if (state === undefined) throw new Error("the app is not loaded"); return state; };
  afterEach(async () => {
    socket().endUnfinished();
    for (const restore of restores.splice(0).reverse()) await restore();
    answer = catalogue;
    const { conversation, kept, replyMarks, workspace } = loaded();
    const { noteVisit } = await import("../../src/browser/app/recent.ts");
    const { replaceRoute } = await import("../../src/browser/app/route.ts");
    const { toasts } = await import("../../src/browser/ui/toast.tsx");
    for (const thread of ["", "story"]) noteVisit("ada", thread);
    const { messageRevision, snapshotRevision } = workspace.connection.selection;
    await acting(() => {
      for (const selected_thread of [null, "story"]) socket().receive({ ...HISTORY, revision: Math.max(messageRevision, snapshotRevision), selected_thread });
      conversation.dismissFailure(workspace.connection.selection);
      workspace.closeSegment();
      workspace.applyThreadListing(LISTING);
      workspace.noteProjects([]);
      workspace.dismissError();
      replaceRoute({ view: "chat" }, new URL(url).pathname);
      for (const { id } of toasts.getSnapshot()) toasts.dismiss(id);
    });
    for (const scope of ["nowhere", ""]) replyMarks.want(scope, []);
    localStorage.clear();
    await acting(kept.changed);
    forgetKeptSettings();
    FakeUpload.started = [];
    FakeUpload.held = false;
    document.body.replaceChildren();
    if (conversation.outgoing(workspace.connection.selection) !== undefined) throw new Error("this test left a message on its way, which every later test would show");
  });
  return {
    state: loaded,
    socket,
    answer: (next: Answer) => { answer = (request) => next(request) ?? catalogue(request); },
    restores,
    sent: (since: number) => socket().sent.slice(since),
  };
}
