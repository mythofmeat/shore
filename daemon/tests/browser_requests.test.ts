import { describe, expect, test } from "bun:test";

import { InterruptedRequestError, type BrowserConnection, type BrowserRequest, type ConnectionUpdate } from "../src/browser/connection.ts";
import { ConversationRequests } from "../src/browser/chat/requests.ts";
import { checkAttachments, conversationRequest, remainingMessageOptions, restoredDraft, type Attachment } from "../src/browser/request_forms.ts";
import type { RequestFinished } from "../src/protocol/server.ts";
import { toasts } from "../src/browser/ui/toast.tsx";
import { MAX_ATTACHMENTS, MAX_FILENAME_BYTES, MAX_MIME_TYPE_BYTES } from "../src/swp/limits.ts";

function image(filename = "a.png", bytes = 1): Attachment {
  return { filename, mime_type: "image/png", file: new Blob([new Uint8Array(bytes)]) };
}

describe("conversation requests", () => {
  test("are checked against the protocol before they go", () => {
    expect(conversationRequest("message", { text: "hi", stream: true, images: [] })).toEqual({ type: "message", text: "hi", stream: true, images: [] });
    expect(conversationRequest("regen", { stream: false, reason: "shorter", tags: ["too long"] })).toEqual({ type: "regen", stream: false, reason: "shorter", tags: ["too long"] });
    expect(() => conversationRequest("message", { text: 3, stream: true, images: [] })).toThrow("Invalid conversation request fields.");
    expect(() => conversationRequest("regen", { stream: "yes" })).toThrow("Invalid conversation request fields.");
  });

  test("keep the options a user changed for the next message, and always the stream switch", () => {
    expect(remainingMessageOptions({ stream: true, absence_seconds: 30, model: "opus" }, { stream: true, absence_seconds: 30, model: "sonnet" })).toEqual({ stream: true, model: "opus" });
  });
});

describe("attachments", () => {
  test("are refused past the count, or the name and type length, however big they are", () => {
    expect(() => checkAttachments([image()])).not.toThrow();
    expect(() => checkAttachments(Array.from({ length: MAX_ATTACHMENTS + 1 }, () => image()))).toThrow(`Maximum ${String(MAX_ATTACHMENTS)} attachments allowed`);
    expect(() => checkAttachments(Array.from({ length: MAX_ATTACHMENTS }, () => image("big.png", 2 * 1024 * 1024)))).not.toThrow();
    expect(() => checkAttachments([image("a".repeat(MAX_FILENAME_BYTES + 1))])).toThrow("Attachment filename or media type is too long");
    expect(() => checkAttachments([image("a".repeat(MAX_FILENAME_BYTES))]), "a name exactly at the limit").not.toThrow();
    expect(() => checkAttachments([{ ...image(), mime_type: "x".repeat(MAX_MIME_TYPE_BYTES) }]), "a type exactly at the limit").not.toThrow();
    expect(() => checkAttachments([image("é".repeat(MAX_FILENAME_BYTES / 2 + 1))])).toThrow("Attachment filename or media type is too long");
    expect(() => checkAttachments([{ ...image(), mime_type: "x".repeat(MAX_MIME_TYPE_BYTES + 1) }])).toThrow("Attachment filename or media type is too long");
  });

  test("of a message put back join the draft's own, sent ones first, and none is dropped even when they are more than a message can have", () => {
    const half = (kind: string, count: number) => Array.from({ length: count }, (_, index) => image(`${kind}${String(index)}`));
    const sent = { text: "sent words", images: half("s", MAX_ATTACHMENTS - 2) };
    const current = { text: "draft words", images: half("d", 3), extra: 7 };
    const restored = restoredDraft(sent, current);
    expect(restored.text).toBe("sent words\n\ndraft words");
    expect(restored.images.map((item) => item.filename)).toEqual([...sent.images.map((item) => item.filename), "d0", "d1", "d2"]);
    expect(restored.extra).toBe(7);
    expect(() => checkAttachments(restored.images)).toThrow("Maximum 16 attachments allowed");
    expect(restoredDraft({ text: "", images: [] }, { text: "draft", images: [] })).toEqual({ text: "draft", images: [] });
    expect(restoredDraft({ text: "sent", images: [] }, { text: "", images: [] }).text).toBe("sent");
  });
});

function connection() {
  const selection: { character: string | null; thread: string | null } = { character: "ada", thread: "main" };
  const listeners = new Set<(update: ConnectionUpdate) => void>();
  const submitted: { request: BrowserRequest; rid: string }[] = [];
  const finishes = new Map<string, (result: RequestFinished) => void>();
  const drops = new Map<string, (error: Error) => void>();
  const uploads: { id: string; file: Blob; over: AbortSignal; progress: (bytes: number) => void; done: () => void; fail: () => void }[] = [];
  let cancels = 0;
  let refusing = false;
  let next = 0;
  const fake = {
    selection,
    subscribe: (listener: (update: ConnectionUpdate) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    submit: (request: BrowserRequest, chosen?: string) => {
      const rid = chosen ?? `r_${String(next += 1)}`;
      submitted.push({ request, rid });
      const finished = new Promise<RequestFinished>((resolve, reject) => { finishes.set(rid, resolve); drops.set(rid, reject); });
      return { rid, finished };
    },
    cancel: () => {
      if (refusing) throw new Error("Cancellation needs an active connection");
      cancels += 1;
    },
  };
  const frame = (message: Record<string, unknown>) => { for (const listener of listeners) listener({ kind: "frame", message } as ConnectionUpdate); };
  const status = () => { for (const listener of listeners) listener({ kind: "status", status: "ready", detail: "" }); };
  const finish = async (rid: string, outcome: RequestFinished["outcome"] = "completed", error?: string) => {
    finishes.get(rid)?.({ rid, outcome, ...(error === undefined ? {} : { error: { code: "provider_error", message: error } }) });
    await Bun.sleep(0);
  };
  const sendFile = (id: string, file: Blob, over: AbortSignal, progress: (bytes: number) => void) => new Promise<void>((resolve, reject) => {
    uploads.push({ id, file, over, progress, done: resolve, fail: () => { reject(new Error("Upload failed")); } });
  });
  const drop = async (rid: string) => { drops.get(rid)?.(new InterruptedRequestError(rid)); await Bun.sleep(0); };
  return { requests: new ConversationRequests(fake as unknown as BrowserConnection, sendFile), uploads, drop, submitted, frame, status, finish, selection, cancels: () => cancels, refuseCancels: () => { refusing = true; } };
}

describe("a conversation's requests in flight", () => {
  test("are active from sending until they finish, in the conversation they were sent from", async () => {
    const link = connection();
    const { requests } = link;
    let heard = 0;
    const stop = requests.subscribe(() => { heard += 1; });
    const sending = requests.submit("message", { text: "hi", stream: true, images: [] }, { rid: "chosen" });
    expect(link.submitted).toEqual([{ request: { type: "message", text: "hi", stream: true, images: [] }, rid: "chosen" }]);
    expect([...requests.getSnapshot()]).toEqual(["chosen"]);
    link.selection.thread = "story";
    expect(requests.activeIn({ character: "ada", thread: "main" })).toBe(true);
    expect(requests.activeIn({ character: "ada", thread: "story" }), "scoped to where it was sent").toBe(false);
    expect(requests.awaitingStream()).toBe("chosen");
    await link.finish("chosen");
    expect(await sending).toEqual({ rid: "chosen", outcome: "completed" });
    expect(requests.getSnapshot().size).toBe(0);
    expect(requests.activeIn({ character: "ada", thread: "main" })).toBe(false);
    expect(heard).toBe(2);
    stop();
  });

  test("stop waiting for a stream once their own reply starts streaming", () => {
    const link = connection();
    const { requests } = link;
    void requests.submit("message", { text: "hi", stream: true, images: [] });
    let heard = 0;
    const stop = requests.subscribe(() => { heard += 1; });
    link.frame({ type: "stream_chunk", rid: "someone-else", text: "x" });
    link.frame({ type: "stream_chunk", text: "no rid" });
    link.frame({ type: "phase", rid: "r_1", phase: "thinking" });
    expect(requests.awaitingStream({ character: "ada", thread: "main" })).toBe("r_1");
    expect(heard).toBe(0);
    link.frame({ type: "stream_start", rid: "r_1" });
    expect(requests.awaitingStream()).toBeUndefined();
    link.frame({ type: "stream_end", rid: "r_1" });
    expect(heard, "started once").toBe(1);
    for (const type of ["stream_chunk", "stream_end"]) {
      const other = connection();
      const tracked = other.requests;
      void tracked.submit("message", { text: "hi", stream: true, images: [] });
      other.frame({ type, rid: "r_1", text: "x", content: "x" });
      expect(tracked.awaitingStream(), type).toBeUndefined();
    }
    stop();
  });

  test("send their files by id, one after another, saying how much has gone, and show them until the daemon accepts the message", async () => {
    const link = connection();
    const { requests, uploads } = link;
    const files = [image("a.png", 30), image("b.png", 70)];
    requests.show("r_1", "Look", files, "m_9");
    void requests.submit("message", { text: "Look", stream: true, images: [] }, { rid: "r_1", files });
    const named = (link.submitted[0]?.request as { image_data?: { upload: string }[] } | undefined)?.image_data ?? [];
    expect(link.submitted[0]?.request).toEqual({ type: "message", text: "Look", stream: true, images: [], image_data: named.map(({ upload }, index) => ({ filename: files[index]?.filename ?? "", mime_type: "image/png", upload })) });
    const ids = named.map(({ upload }) => upload);
    expect([ids.length, new Set(ids).size, ids.every((id) => /^[a-f0-9-]{36}$/.test(id))]).toEqual([2, 2, true]);
    const here = { character: "ada", thread: "main" };
    const shown = requests.outgoing(here);
    expect([shown?.text, shown?.files === files, shown?.after, shown?.percent]).toEqual(["Look", true, "m_9", 0]);
    expect([requests.outgoing({ character: "ada", thread: "story" }), requests.awaitingStream(here), requests.activeIn(here)], "shown only where it was sent, in place of the reply to come").toEqual([undefined, undefined, true]);

    let heard = 0;
    const stop = requests.subscribe(() => { heard += 1; });
    const active = requests.getSnapshot();
    const percents: [number | undefined, number][] = [];
    for (const [index, bytes] of [[0, 0], [0, 15], [0, 15.5], [0, 30]] as const) { uploads[index]?.progress(bytes); percents.push([requests.outgoing(here)?.percent, heard]); }
    expect(percents, "told only when the number changes").toEqual([[0, 0], [15, 1], [15, 1], [30, 2]]);
    expect(uploads.map(({ id, file }) => [id, file === files[0]?.file]), "the second waits its turn").toEqual([[ids[0] ?? "", true]]);
    uploads[0]?.done();
    await Bun.sleep(0);
    expect(uploads.map(({ id, file }) => [id, file.size])).toEqual([[ids[0] ?? "", 30], [ids[1] ?? "", 70]]);
    uploads[1]?.progress(35);
    expect([requests.outgoing(here)?.percent, requests.outgoing(here) === shown, requests.getSnapshot() === active], "nothing but the number changes").toEqual([65, true, true]);
    uploads[1]?.progress(70);
    expect(requests.outgoing(here)?.percent).toBe(100);
    uploads[1]?.done();
    await Bun.sleep(0);
    expect(requests.outgoing(here), "sent is not yet accepted").toBe(shown);
    const before = heard;
    link.frame({ type: "request_accepted", rid: "r_1" });
    expect([requests.outgoing(here), requests.awaitingStream(here), heard - before, requests.getSnapshot() === active]).toEqual([undefined, "r_1", 1, false]);
    link.frame({ type: "request_accepted", rid: "r_1" });
    expect(heard - before, "accepted once").toBe(1);
    stop();
  });

  test("with no files name none, upload nothing, and wait for their reply at once", () => {
    const link = connection();
    link.requests.show("r_1", "hi", [], undefined);
    void link.requests.submit("message", { text: "hi", stream: true, images: [] }, { rid: "r_1", files: [] });
    expect([link.submitted[0]?.request, link.uploads.length, link.requests.outgoing({ character: "ada", thread: "main" })?.text, link.requests.awaitingStream()]).toEqual([{ type: "message", text: "hi", stream: true, images: [] }, 0, "hi", "r_1"]);
  });

  test("are shown where they were written before they are sent, until they are hidden or end without being taken", async () => {
    const link = connection();
    const { requests } = link;
    const here = { character: "ada", thread: "main" };
    let heard = 0;
    requests.subscribe(() => { heard += 1; });
    requests.show("r_1", "hi", [], undefined);
    expect([requests.outgoing(here)?.text, requests.outgoing({ character: "ada", thread: "story" }), requests.activeIn(here), heard]).toEqual(["hi", undefined, false, 1]);
    requests.hide("r_1");
    requests.hide("r_1");
    expect([requests.outgoing(here), heard]).toEqual([undefined, 2]);
    requests.show("r_2", "again", [], undefined);
    const refused = requests.submit("message", { text: "again", stream: true, images: [] }, { rid: "r_2" });
    await link.finish("r_2", "failed", "this thread is full");
    expect([(await refused).outcome, requests.outgoing(here)]).toEqual(["failed", undefined]);
  });

  test("count an empty file as nothing gone yet, and the last byte as everything", () => {
    for (const [size, sent, percent] of [[0, 0, 0], [1, 1, 100]] as const) {
      const link = connection();
      const files = [image("a.txt", size)];
      link.requests.show("r_1", "", files, undefined);
      void link.requests.submit("message", { text: "", stream: true }, { rid: "r_1", files });
      link.uploads[0]?.progress(sent);
      expect(link.requests.outgoing({ character: "ada", thread: "main" })?.percent).toBe(percent);
    }
  });

  test("stop sending files once they finish, and after one fails, but go on when only the connection dropped", async () => {
    const files = [image("a.png"), image("b.png")];
    const ended = connection();
    const stopped = ended.requests.submit("message", { text: "", stream: true }, { files });
    expect(ended.uploads[0]?.over.aborted).toBe(false);
    await ended.finish("r_1", "cancelled");
    expect((await stopped).outcome).toBe("cancelled");
    expect([ended.uploads[0]?.over.aborted, ended.requests.outgoing({ character: "ada", thread: "main" })]).toEqual([true, undefined]);
    ended.uploads[0]?.done();
    await Bun.sleep(0);
    expect(ended.uploads.length, "the second never starts").toBe(1);

    const failing = connection();
    void failing.requests.submit("message", { text: "", stream: true }, { files });
    failing.uploads[0]?.fail();
    await Bun.sleep(0);
    expect([failing.uploads.length, failing.requests.getSnapshot().size], "the message itself says what went wrong").toEqual([1, 1]);

    const dropped = connection();
    const interrupted = dropped.requests.submit("message", { text: "", stream: true }, { files }).then(() => "", (error: unknown) => error instanceof InterruptedRequestError);
    await dropped.drop("r_1");
    expect([await interrupted, dropped.uploads[0]?.over.aborted, dropped.requests.getSnapshot().size]).toEqual([true, false, 0]);
    dropped.uploads[0]?.done();
    await Bun.sleep(0);
    expect(dropped.uploads.length, "Shore is still waiting for them").toBe(2);
  });

  test("tell their sender when the daemon accepts them, once", () => {
    const link = connection();
    const { requests } = link;
    let accepted = 0;
    void requests.submit("message", { text: "hi", stream: true, images: [] }, { accepted: () => { accepted += 1; } });
    link.frame({ type: "request_accepted", rid: "elsewhere" });
    link.frame({ type: "request_accepted", rid: "r_1" });
    link.frame({ type: "request_accepted", rid: "r_1" });
    expect(accepted).toBe(1);
    expect(requests.getSnapshot().has("r_1"), "accepted is not finished").toBe(true);
  });

  test("forget everything about a request once it finishes, so its id can be used again", async () => {
    const link = connection();
    const { requests } = link;
    let accepted = 0;
    const first = requests.submit("message", { text: "hi", stream: true, images: [] }, { rid: "again", accepted: () => { accepted += 1; } });
    link.frame({ type: "stream_start", rid: "again" });
    expect(requests.awaitingStream()).toBeUndefined();
    await link.finish("again", "failed");
    await first;
    link.frame({ type: "request_accepted", rid: "again" });
    expect(accepted, "a finished request is not accepted late").toBe(0);
    void requests.submit("message", { text: "hi", stream: true, images: [] }, { rid: "again" });
    expect(requests.awaitingStream(), "the new request has not started").toBe("again");
  });

  test("ignore the connection's own news, and stop telling a listener that left", async () => {
    const link = connection();
    const { requests } = link;
    let heard = 0;
    const stop = requests.subscribe(() => { heard += 1; });
    expect(() => { link.status(); }).not.toThrow();
    stop();
    const sending = requests.submit("message", { text: "hi", stream: true, images: [] });
    await link.finish("r_1");
    await sending;
    expect(heard).toBe(0);
  });

  test("regenerations are listed until they finish, and pending until their stream starts", async () => {
    const link = connection();
    const { requests } = link;
    const regenerating = requests.regenerate({ reason: "  shorter please  ", tags: ["too long"] }, false);
    expect(link.submitted.at(-1)?.request).toEqual({ type: "regen", stream: false, reason: "shorter please", tags: ["too long"] });
    expect(requests.regens()).toEqual(["r_1"]);
    expect(requests.pendingRegens({ character: "ada", thread: "main" })).toEqual(["r_1"]);
    expect(requests.regens({ character: "bo", thread: "main" })).toEqual([]);
    link.frame({ type: "stream_start", rid: "r_1" });
    expect(requests.pendingRegens()).toEqual([]);
    await link.finish("r_1");
    await regenerating;
    expect(requests.regens()).toEqual([]);
    void requests.regenerate({ reason: "   ", tags: [] });
    expect(link.submitted.at(-1)?.request, "a blank reason and no tags is a plain reroll").toEqual({ type: "regen", stream: true });
    void requests.regenerate({ anotherTake: true });
    expect(link.submitted.at(-1)?.request).toEqual({ type: "regen", stream: true, another_take: true });
  });

  test("a regeneration that does not complete says why", async () => {
    const outcomes: [RequestFinished["outcome"], string | undefined, string][] = [
      ["cancelled", undefined, "Error: Regeneration stopped"],
      ["superseded", undefined, "Error: Regeneration did not complete"],
      ["failed", undefined, "Error: Regeneration did not complete"],
      ["failed", "the provider is down", ""],
    ];
    for (const [outcome, error, said] of outcomes) {
      const link = connection();
      const { requests } = link;
      const regenerating = requests.regenerate().then(() => "", (problem: unknown) => String(problem));
      await link.finish("r_1", outcome, error);
      expect([await regenerating, requests.failure({ character: "ada", thread: "main" })], "one the model failed is kept for its thread instead").toEqual([said, said === "" ? error : undefined]);
    }
  });

  test("a reply starting in a thread puts away why the one before it failed, and only there", async () => {
    const link = connection();
    const { requests } = link;
    const scope = { character: "ada", thread: "main" };
    const regenerating = requests.regenerate();
    await link.finish("r_1", "failed", "the provider is down");
    await regenerating;
    link.selection.thread = "side";
    link.frame({ type: "stream_start", rid: "r_2" });
    expect(requests.failure(scope)).toBe("the provider is down");
    link.selection.thread = "main";
    link.frame({ type: "stream_chunk", rid: "r_3" });
    expect(requests.failure(scope)).toBe("the provider is down");
    link.frame({ type: "stream_start", rid: "r_3" });
    expect(requests.failure(scope)).toBeUndefined();
  });

  test("Stop cancels the reply, and while Shore is reconnecting says the reply wasn't stopped", () => {
    for (const shown of toasts.getSnapshot()) toasts.dismiss(shown.id);
    const link = connection();
    const { requests } = link;
    requests.cancel();
    expect([link.cancels(), toasts.getSnapshot()]).toEqual([1, []]);
    link.refuseCancels();
    requests.cancel();
    expect(toasts.getSnapshot().map(({ text, tone }) => ({ text, tone }))).toEqual([{ text: "Could not stop response while reconnecting. Try again shortly.", tone: "error" }]);
  });

  test("continuing a reply sends a message with nothing in it, and one that does not complete says why", async () => {
    const outcomes: [RequestFinished["outcome"], string | undefined, string][] = [
      ["completed", undefined, "continued"],
      ["failed", "the provider is down", "Error: the provider is down"],
      ["cancelled", undefined, "Error: Response stopped"],
      ["superseded", undefined, "Error: Response did not complete"],
    ];
    for (const [outcome, error, said] of outcomes) {
      const link = connection();
      const continuing = link.requests.continueReply(false).then(() => "continued", (problem: unknown) => String(problem));
      expect(link.submitted.at(-1)?.request).toEqual({ type: "message", text: "", stream: false, images: [] });
      await link.finish("r_1", outcome, error);
      expect(await continuing).toBe(said);
    }
  });
});
