import { expect, test } from "bun:test";

import { uploadAttachment } from "../../src/browser/upload.ts";
import { useApp } from "./app.ts";
import { FakeUpload } from "./daemon.ts";

useApp();

const ID = "0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d";

function uploading() {
  FakeUpload.held = true;
  const file = new Blob(["abc"]);
  const over = new AbortController();
  const sent: number[] = [];
  const outcome = uploadAttachment(ID, file, over.signal, (bytes) => { sent.push(bytes); }).then(() => "sent", (error: unknown) => String(error));
  const request = FakeUpload.started.at(-1);
  if (request === undefined) throw new Error("nothing was sent");
  return { file, over, sent, outcome, request };
}

test("a file goes to its own address, says how much of it has gone, and is over once Shore has it", async () => {
  const { file, over, sent, outcome, request } = uploading();
  expect([request.asked, request.body === file]).toEqual([`PUT /api/attachments/${ID}`, true]);
  request.sent(1);
  request.sent(3);
  request.end(204);
  expect([await outcome, sent, request.aborted]).toEqual(["sent", [1, 3], false]);
  expect(over.signal.aborted).toBe(false);
});

test("a refusal, a cut connection and being told to stop each fail it", async () => {
  for (const status of [500, 200, 0]) {
    const { outcome, request } = uploading();
    request.end(status);
    expect(await outcome, String(status)).toBe("Error: Upload failed");
  }
  const { over, outcome, request } = uploading();
  over.abort();
  expect([await outcome, request.aborted]).toEqual(["Error: Upload failed", true]);
});
