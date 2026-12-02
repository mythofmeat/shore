import { describe, expect, spyOn, test } from "bun:test";

import { firstVideoFrame, videoMime } from "../src/tools/video.ts";
import { rejectionOf } from "./support/outcome.ts";

const EBML = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);

test("a WebM video is told by its EBML header naming webm within the first 64 bytes", () => {
  const named = (at: number) => videoMime(Buffer.concat([EBML, Buffer.alloc(at - EBML.length), Buffer.from("webm"), Buffer.alloc(8)]));
  expect([named(4), named(60), named(61)]).toStrictEqual(["video/webm", "video/webm", undefined]);
});

describe("a video's first frame", () => {
  const ffmpeg = (run: () => { exit: number; frame: string }) => spyOn(Bun, "spawn").mockImplementation((() => {
    const { exit, frame } = run();
    return { stdout: new Response(frame).body, exited: Promise.resolve(exit) };
  }) as never);

  test("is what ffmpeg writes when it ends well, even a single byte, and nothing when it writes nothing or fails", async () => {
    const outcomes = [{ exit: 0, frame: "png!" }, { exit: 0, frame: "p" }, { exit: 0, frame: "" }, { exit: 1, frame: "png!" }];
    let next = 0;
    const spawn = ffmpeg(() => outcomes[next++] ?? { exit: 1, frame: "" });
    try {
      const frames = [];
      for (let n = 0; n < outcomes.length; n += 1) frames.push((await firstVideoFrame("clip.webm"))?.toString());
      expect(frames).toStrictEqual(["png!", "p", undefined, undefined]);
    } finally {
      spawn.mockRestore();
    }
  });

  test("is nothing when ffmpeg can't be started, and a stop is passed on instead", async () => {
    const spawn = ffmpeg(() => {
      throw new Error("ffmpeg: not found");
    });
    try {
      expect(await firstVideoFrame("clip.webm")).toBeUndefined();
      const stop = new AbortController();
      stop.abort(new Error("the reply was stopped"));
      expect(await rejectionOf(firstVideoFrame("clip.webm", stop.signal))).toBe(stop.signal.reason);
    } finally {
      spawn.mockRestore();
    }
  });
});
