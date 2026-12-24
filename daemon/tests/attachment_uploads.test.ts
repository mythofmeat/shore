import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CommandError } from "../src/commands/errors.ts";
import { sha256Hex } from "../src/engine/picture_files.ts";
import { AttachmentUploads, receiveAttachments, uploadIds } from "../src/handler/attachment_uploads.ts";
import { DEFAULT_IMAGE_CACHE_BYTES, setImageCacheLimit } from "../src/storage/image_cache.ts";
import { outcomeOf, rejectionOf } from "./support/outcome.ts";
import { until } from "./support/until.ts";

const MIB = 1024 * 1024;
const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const never = new AbortController().signal;

afterEach(() => {
  jest.useRealTimers();
  setImageCacheLimit(DEFAULT_IMAGE_CACHE_BYTES);
});

const place = () => join(mkdtempSync(join(tmpdir(), "shore-uploads-")), "arriving");
const bytes = (size: number) => new Uint8Array(size).map((_, at) => at % 251);
const whole = (content: string | Uint8Array) => new Blob([content]).stream();
const kept = (directory: string) => existsSync(directory) ? readdirSync(directory) : [];

function arriving() {
  let source: ReadableStreamDefaultController<Uint8Array> | undefined;
  const state = { cancelled: false, asked: 0 };
  const body = new ReadableStream<Uint8Array>({ start: (controller) => { source = controller; }, pull: () => { state.asked += 1; }, cancel: () => { state.cancelled = true; } }, { highWaterMark: 0 });
  return { body, state, push: (piece: Uint8Array) => source?.enqueue(piece), end: () => source?.close(), fail: (error: Error) => source?.error(error) };
}

const cutOff = () => Object.assign(new Error("The connection was closed."), { name: "AbortError" });

describe("a file sent apart from its message", () => {
  test("arrives in pieces and is there whole, with its size and hash, for the message that names it", async () => {
    const directory = place();
    const uploads = new AttachmentUploads(directory);
    const sent = bytes(3 * MIB + 5);
    const pieces = new ReadableStream<Uint8Array>({ start(controller) { for (let at = 0; at < sent.length; at += 700_000) controller.enqueue(sent.subarray(at, at + 700_000)); controller.close(); } });
    await uploads.receive("laptop", A, pieces);
    const { signal } = new AbortController();
    const unlistened = spyOn(signal, "removeEventListener");
    const file = await uploads.take("laptop", A, "film.mkv", signal);
    expect(unlistened, "nothing is left listening for its message to stop").toHaveBeenCalledTimes(1);
    expect([file.bytes, file.sha256]).toEqual([sent.length, sha256Hex(sent)]);
    expect(sha256Hex(await Bun.file(file.path).bytes())).toBe(sha256Hex(sent));
    expect(kept(directory).map((name) => join(directory, name))).toEqual([file.path]);
    expect(statSync(directory).mode & 0o777, "only its owner can look into the folder").toBe(0o700);
  });

  test("may start after its message, which waits for it", async () => {
    const uploads = new AttachmentUploads(place());
    const waiting = uploads.take("laptop", A, "a.txt", never);
    const file = arriving();
    const received = uploads.receive("laptop", A, file.body);
    file.push(bytes(10));
    file.end();
    await received;
    expect((await waiting).bytes).toBe(10);
  });

  test("may be empty", async () => {
    const uploads = new AttachmentUploads(place());
    await uploads.receive("laptop", A, whole(""));
    expect(await uploads.take("laptop", A, "empty.txt", never)).toMatchObject({ bytes: 0, sha256: sha256Hex(new Uint8Array()) });
  });

  test("belongs to whoever sent it: another device using its id gets its own", async () => {
    const uploads = new AttachmentUploads(place());
    await uploads.receive("laptop", A, whole("from the laptop"));
    await uploads.receive("phone", A, whole("phone"));
    await uploads.discard("phone", [A]);
    expect((await uploads.take("laptop", A, "a.txt", never)).bytes).toBe("from the laptop".length);
  });

  test("can't be sent again under the same id, whether the first is still arriving or has arrived, and the first is unharmed", async () => {
    const uploads = new AttachmentUploads(place());
    const first = arriving();
    const received = uploads.receive("laptop", A, first.body);
    expect(await outcomeOf(uploads.receive("laptop", A, whole("second")))).toThrow("already uploaded");
    first.push(bytes(4));
    first.end();
    await received;
    expect(await outcomeOf(uploads.receive("laptop", A, whole("third")))).toThrow("already uploaded");
    expect((await uploads.take("laptop", A, "a.txt", never)).bytes).toBe(4);
  });

  test("leaves nothing an earlier run was still holding, and the folder is cleared only once", async () => {
    const directory = place();
    mkdirSync(directory);
    writeFileSync(join(directory, "left-behind"), "old");
    const uploads = new AttachmentUploads(directory);
    await uploads.receive("laptop", A, whole("one"));
    await uploads.receive("laptop", B, whole("two"));
    expect(kept(directory)).toHaveLength(2);
    expect(kept(directory)).not.toContain("left-behind");
  });
});

describe("a file that doesn't make it", () => {
  test("when the connection is cut, both sides are told, and nothing of it is kept", async () => {
    const directory = place();
    const uploads = new AttachmentUploads(directory);
    const file = arriving();
    const received = uploads.receive("laptop", A, file.body);
    const waiting = rejectionOf(uploads.take("laptop", A, "film.mkv", never));
    file.push(bytes(10));
    await until(() => kept(directory).length === 1, "the file to start arriving");
    file.fail(cutOff());
    expect(await outcomeOf(received)).toThrow("connection lost");
    const told = await waiting;
    expect(told).toBeInstanceOf(CommandError);
    expect(told).toMatchObject({ code: "invalid_request", message: "Upload of film.mkv failed: connection lost" });
    expect(kept(directory)).toEqual([]);
    expect(await rejectionOf(uploads.take("laptop", A, "film.mkv", never)), "a message sent after it hears at once").toMatchObject({ message: "Upload of film.mkv failed: connection lost" });
  });

  test("when nothing arrives for a minute it is given up, and the sender's stream is let go", async () => {
    const directory = place();
    const uploads = new AttachmentUploads(directory);
    await uploads.receive("laptop", B, whole("so the folder is there"));
    await uploads.discard("laptop", [B]);
    jest.useFakeTimers();
    const file = arriving();
    const received = rejectionOf(uploads.receive("laptop", A, file.body));
    const waiting = rejectionOf(uploads.take("laptop", A, "film.mkv", never));
    await turnsUntil(() => file.state.asked === 1, "waiting for the first piece");
    jest.advanceTimersByTime(59_999);
    file.push(bytes(1));
    await turnsUntil(() => file.state.asked === 2, "waiting for the next piece");
    jest.advanceTimersByTime(59_999);
    await turnOver();
    expect(kept(directory), "slow is fine, so long as it keeps coming").toHaveLength(1);
    jest.advanceTimersByTime(1);
    expect(await received).toMatchObject({ code: "invalid_request", message: "no data received for 60 seconds" });
    expect(await waiting).toMatchObject({ message: "Upload of film.mkv failed: no data received for 60 seconds" });
    expect([file.state.cancelled, kept(directory)]).toEqual([true, []]);
  });

  test("when it never starts, its message gives up after a minute, and it can still be sent for another try", async () => {
    const directory = place();
    const uploads = new AttachmentUploads(directory);
    jest.useFakeTimers();
    const waiting = rejectionOf(uploads.take("laptop", A, "film.mkv", never));
    jest.advanceTimersByTime(59_999);
    await turnOver();
    jest.advanceTimersByTime(1);
    expect(await waiting).toMatchObject({ code: "invalid_request", message: "Upload of film.mkv failed: no data received for 60 seconds" });
    jest.useRealTimers();
    await uploads.receive("laptop", A, whole("late"));
    expect((await uploads.take("laptop", A, "film.mkv", never)).bytes).toBe(4);
    await uploads.discard("laptop", [A]);
    expect(kept(directory)).toEqual([]);
  });

  test("when it is bigger than the image cache it is refused, by the size it gives or else once it gets there", async () => {
    const directory = place();
    const uploads = new AttachmentUploads(directory);
    setImageCacheLimit(30 * MIB);
    const reason = "larger than the image cache can hold (daemon.image_cache_bytes)";
    await uploads.receive("laptop", A, whole(bytes(30 * MIB)), 30 * MIB);
    const declared = arriving();
    expect(await rejectionOf(uploads.receive("laptop", B, declared.body, 30 * MIB + 1))).toMatchObject({ code: "invalid_request", message: reason });
    await uploads.discard("laptop", [A, B]);
    const grows = arriving();
    const received = rejectionOf(uploads.receive("laptop", A, grows.body));
    grows.push(bytes(30 * MIB));
    grows.push(bytes(1));
    expect(await received).toMatchObject({ code: "invalid_request", message: reason });
    expect([grows.state.cancelled, kept(directory)]).toEqual([true, []]);
    expect(await rejectionOf(uploads.take("laptop", A, "disk.iso", never))).toMatchObject({ message: `Upload of disk.iso failed: ${reason}` });
  });

  test("a small image cache still lets in what fits in a message", async () => {
    const uploads = new AttachmentUploads(place());
    setImageCacheLimit(0);
    await uploads.receive("laptop", A, whole(bytes(20 * MIB)), 20 * MIB);
    expect((await uploads.take("laptop", A, "a.wav", never)).bytes).toBe(20 * MIB);
    expect(await outcomeOf(uploads.receive("laptop", B, whole(bytes(20 * MIB + 1))))).toThrow("larger than the image cache can hold");
  });

  test("when the disk won't take it, the reason is the disk's own, and the next one is tried afresh", async () => {
    const parent = join(mkdtempSync(join(tmpdir(), "shore-uploads-")), "cache");
    writeFileSync(parent, "a file where the folder should be");
    const uploads = new AttachmentUploads(join(parent, "arriving"));
    const refused = await rejectionOf(uploads.receive("laptop", A, whole("words")));
    expect(refused).toBeInstanceOf(CommandError);
    expect(refused).toMatchObject({ code: "internal_error" });
    expect((refused as Error).message).toStartWith("ENOTDIR");
    expect(await rejectionOf(uploads.take("laptop", A, "a.txt", never))).toMatchObject({ code: "internal_error", message: `Upload of a.txt failed: ${(refused as Error).message}` });
    rmSync(parent);
    await uploads.receive("laptop", B, whole("words"));
    expect((await uploads.take("laptop", B, "b.txt", never)).bytes).toBe(5);
  });

  test("somebody clearing the cache meanwhile doesn't hide why a file didn't arrive, and the folder is made again", async () => {
    const directory = place();
    const uploads = new AttachmentUploads(directory);
    const file = arriving();
    const received = rejectionOf(uploads.receive("laptop", A, file.body));
    await until(() => kept(directory).length === 1, "the file to start arriving");
    rmSync(directory, { recursive: true });
    file.fail(cutOff());
    expect(await received).toMatchObject({ message: "connection lost" });
    await uploads.receive("laptop", B, whole("two"));
    expect(kept(directory)).toHaveLength(1);
  });
});

describe("a message that no longer wants its files", () => {
  test("stops waiting at once when it is stopped, before or while it waits", async () => {
    const uploads = new AttachmentUploads(place());
    const stop = new AbortController();
    const waiting = rejectionOf(uploads.take("laptop", A, "a.txt", stop.signal));
    stop.abort();
    expect(await waiting).toMatchObject({ name: "AbortError" });
    expect(await waiting).not.toBeInstanceOf(CommandError);
    await uploads.receive("laptop", B, whole("here already"));
    expect(await rejectionOf(uploads.take("laptop", B, "b.txt", stop.signal)), "even one that is already here").toMatchObject({ name: "AbortError" });
  });

  test("lets go of its files, whole or still arriving, and of no others", async () => {
    const directory = place();
    const uploads = new AttachmentUploads(directory);
    const C = "00000000-0000-4000-8000-00000000000c";
    await uploads.receive("laptop", A, whole("whole"));
    await uploads.receive("laptop", C, whole("another message's"));
    const file = arriving();
    const received = rejectionOf(uploads.receive("laptop", B, file.body));
    file.push(bytes(10));
    await until(() => kept(directory).length === 3, "the last file to start arriving");
    await uploads.discard("laptop", [A, B, "never-heard-of"]);
    expect(await received).toMatchObject({ code: "invalid_request", message: "message not sent" });
    expect(file.state.cancelled).toBe(true);
    expect(kept(directory).map((name) => join(directory, name))).toEqual([(await uploads.take("laptop", C, "c.txt", never)).path]);
  });

  test("frees an id nothing was ever sent under without waiting for it, and its deadline goes with it", async () => {
    jest.useFakeTimers();
    const uploads = new AttachmentUploads(place());
    const stop = new AbortController();
    const waiting = rejectionOf(uploads.take("laptop", A, "a.txt", stop.signal));
    stop.abort();
    await waiting;
    await uploads.discard("laptop", [A]);
    await uploads.receive("laptop", A, whole("sent after all"));
    jest.advanceTimersByTime(60_000);
    expect((await uploads.take("laptop", A, "a.txt", never)).bytes).toBe("sent after all".length);
  });

  test("a file waiting to be asked for doesn't keep the daemon from exiting", async () => {
    const timers = spyOn(globalThis, "setTimeout");
    try {
      await new AttachmentUploads(place()).receive("laptop", A, whole("early"));
      const day = timers.mock.calls.findIndex(([, ms]) => ms === 24 * 60 * 60_000);
      expect((timers.mock.results[day]?.value as ReturnType<typeof setTimeout> | undefined)?.hasRef()).toBe(false);
    } finally { timers.mockRestore(); }
  });

  test("a file that no message asks for is deleted after a day", async () => {
    const directory = place();
    const uploads = new AttachmentUploads(directory);
    await uploads.receive("laptop", B, whole("so the folder is there"));
    await uploads.discard("laptop", [B]);
    jest.useFakeTimers();
    await uploads.receive("laptop", A, whole("forgotten"));
    jest.advanceTimersByTime(24 * 60 * 60_000 - 1);
    await turnOver();
    expect(kept(directory)).toHaveLength(1);
    jest.advanceTimersByTime(1);
    await turnsUntil(() => kept(directory).length === 0, "deleting the file");
  });
});

describe("a message's attachments", () => {
  const file = { path: "/arrived", bytes: 1, sha256: "f" };

  test("are taken in the order they were given, each from where it is: in the message or sent apart", async () => {
    const asked: unknown[] = [];
    const uploads = { take: async (...from: unknown[]) => { asked.push(from.slice(0, 3)); return file; } };
    const sent = [
      { filename: "a.png", data: "aGk=", mime_type: "image/png" },
      { filename: "b.mkv", upload: B, mime_type: "video/x-matroska" },
      { filename: "c.txt", upload: A, data: null, mime_type: null },
      { filename: "d.txt", data: "aGk=", upload: null },
    ];
    expect(await receiveAttachments(uploads, "laptop", sent, never)).toEqual([
      { filename: "a.png", mime_type: "image/png", data: "aGk=" },
      { filename: "b.mkv", mime_type: "video/x-matroska", file },
      { filename: "c.txt", file },
      { filename: "d.txt", data: "aGk=" },
    ]);
    expect(asked).toEqual([["laptop", B, "b.mkv"], ["laptop", A, "c.txt"]]);
    expect(uploadIds(sent)).toEqual([B, A]);
  });

  test("stop being waited for with their message", async () => {
    const stop = new AbortController();
    const waiting = rejectionOf(receiveAttachments(new AttachmentUploads(place()), "laptop", [{ filename: "a.txt", upload: A }], stop.signal));
    stop.abort();
    expect(await waiting).toMatchObject({ name: "AbortError" });
  });
});

const turn = () => Bun.file(import.meta.path).slice(0, 1).bytes();

async function turnOver(): Promise<void> {
  for (let turns = 0; turns < 20; turns += 1) await turn();
}

async function turnsUntil(holds: () => boolean, what: string): Promise<void> {
  for (let turns = 0; !holds(); turns += 1) {
    if (turns === 50_000) throw new Error(`${what} never happened`);
    await turn();
  }
}
