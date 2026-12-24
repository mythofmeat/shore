import { createHash } from "node:crypto";
import { mkdir, open, rm } from "node:fs/promises";
import { join } from "node:path";

import { CommandError, internalError, invalidRequest } from "../commands/errors.ts";
import { abortRejection, isAbortError } from "../llm/abort.ts";
import { describeError } from "../llm/errors.ts";
import type { ImageUpload as SentAttachment } from "../protocol/client.ts";
import { imageCacheLimit } from "../storage/image_cache.ts";
import { MAX_ATTACHMENT_BYTES } from "../swp/limits.ts";
import type { ImageUpload, ReceivedFile } from "./images.ts";

const STALL_MS = 60_000;
const UNCLAIMED_MS = 24 * 60 * 60_000;

interface Upload {
  readonly arrival: PromiseWithResolvers<ReceivedFile>;
  readonly stop: AbortController;
  started: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
}

export class AttachmentUploads {
  readonly #uploads = new Map<string, Upload>();
  #cleared: Promise<void> | undefined;

  constructor(readonly directory: string, readonly stallMs = STALL_MS, readonly unclaimedMs = UNCLAIMED_MS) {}

  async receive(owner: string, id: string, body: ReadableStream<Uint8Array>, declaredBytes?: number): Promise<void> {
    const upload = this.#upload(owner, id);
    if (upload.started) throw invalidRequest("already uploaded");
    upload.started = true;
    try {
      upload.arrival.resolve(await this.#store(upload, body, declaredBytes));
    } catch (error) {
      const failure = error instanceof CommandError ? error : isAbortError(error) ? invalidRequest("connection lost") : internalError(describeError(error));
      upload.arrival.reject(failure);
      throw failure;
    } finally {
      this.#after(upload, this.unclaimedMs, () => { void this.discard(owner, [id]); });
    }
  }

  async take(owner: string, id: string, filename: string, signal: AbortSignal): Promise<ReceivedFile> {
    signal.throwIfAborted();
    const upload = this.#upload(owner, id);
    if (!upload.started) {
      this.#after(upload, this.stallMs, () => {
        this.#uploads.delete(keyOf(owner, id));
        upload.arrival.reject(this.#stalled());
      });
    }
    const stopped = abortRejection(signal);
    try {
      return await Promise.race([upload.arrival.promise, stopped.promise]);
    } catch (error) {
      if (!(error instanceof CommandError)) throw error;
      throw new CommandError(error.code, `Upload of ${filename} failed: ${error.message}`);
    } finally {
      stopped.dispose();
    }
  }

  async discard(owner: string, ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      const upload = this.#uploads.get(keyOf(owner, id));
      if (upload === undefined) continue;
      this.#uploads.delete(keyOf(owner, id));
      clearTimeout(upload.timer);
      if (!upload.started) continue;
      upload.stop.abort(invalidRequest("message not sent"));
      const file = await upload.arrival.promise.catch(() => undefined);
      if (file !== undefined) await rm(file.path, { force: true });
    }
  }

  #upload(owner: string, id: string): Upload {
    const known = this.#uploads.get(keyOf(owner, id));
    if (known !== undefined) return known;
    const upload: Upload = { arrival: Promise.withResolvers(), stop: new AbortController(), started: false, timer: undefined };
    upload.arrival.promise.catch(() => {});
    this.#uploads.set(keyOf(owner, id), upload);
    return upload;
  }

  async #store(upload: Upload, body: ReadableStream<Uint8Array>, declaredBytes: number | undefined): Promise<ReceivedFile> {
    if (declaredBytes !== undefined) refuseOverCache(declaredBytes);
    this.#cleared ??= rm(this.directory, { recursive: true }).catch(() => {});
    await this.#cleared;
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const path = join(this.directory, crypto.randomUUID());
    const { signal } = upload.stop;
    const reader = body.getReader();
    const cancel = (): void => { void reader.cancel().catch(() => {}); };
    signal.addEventListener("abort", cancel);
    const hash = createHash("sha256");
    let bytes = 0;
    try {
      const file = await open(path, "wx");
      try {
        for (;;) {
          this.#after(upload, this.stallMs, () => { upload.stop.abort(this.#stalled()); });
          const { done, value } = await reader.read();
          signal.throwIfAborted();
          if (done) return { path, bytes, sha256: hash.digest("hex") };
          bytes += value.byteLength;
          refuseOverCache(bytes);
          hash.update(value);
          await file.writeFile(value);
        }
      } finally {
        await file.close();
      }
    } catch (error) {
      cancel();
      await rm(path, { force: true });
      throw error;
    }
  }

  #after(upload: Upload, ms: number, act: () => void): void {
    clearTimeout(upload.timer);
    upload.timer = setTimeout(act, ms);
    upload.timer.unref();
  }

  #stalled(): CommandError {
    return invalidRequest(`no data received for ${String(this.stallMs / 1000)} seconds`);
  }
}

function keyOf(owner: string, id: string): string {
  return `${owner} ${id}`;
}

function refuseOverCache(bytes: number): void {
  if (bytes > Math.max(imageCacheLimit(), MAX_ATTACHMENT_BYTES)) throw invalidRequest("larger than the image cache can hold (daemon.image_cache_bytes)");
}

export function uploadIds(attachments: readonly SentAttachment[]): string[] {
  return attachments.flatMap(({ upload }) => typeof upload === "string" ? [upload] : []);
}

export async function receiveAttachments(uploads: Pick<AttachmentUploads, "take">, owner: string, attachments: readonly SentAttachment[], signal: AbortSignal): Promise<ImageUpload[]> {
  const received: ImageUpload[] = [];
  for (const { filename, mime_type, data, upload } of attachments) {
    received.push({
      filename,
      ...(typeof mime_type === "string" ? { mime_type } : {}),
      ...(typeof upload === "string" ? { file: await uploads.take(owner, upload, filename, signal) } : { data: data ?? "" }),
    });
  }
  return received;
}
