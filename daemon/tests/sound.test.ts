import { describe, expect, spyOn, test } from "bun:test";
import { mkdir, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { MAX_SENT_AUDIO_BYTES } from "../src/storage/sent_pictures.ts";
import { Texts } from "../src/texts/texts.ts";
import { playableSound, soundAsMp3, soundMime } from "../src/tools/sound.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

const header = (...parts: (string | number[])[]): Buffer => Buffer.concat(parts.map((part) => typeof part === "string" ? Buffer.from(part, "latin1") : Buffer.from(part)));

test("a sound file is known by its first bytes, whatever its name", () => {
  expect([
    header("RIFF", [1, 2, 3, 4], "WAVEfmt "),
    header("FORM", [0, 0, 0, 9], "AIFFCOMM"),
    header("FORM", [0, 0, 0, 9], "AIFCFVER"),
    header("fLaC", [0, 0, 0, 34]),
    header("OggS", [0, 2]),
    header([0, 0, 0, 32], "ftypM4A ", [0, 0, 2, 0]),
    header([0, 0, 0, 32], "ftypM4B "),
    header([0, 0, 0, 32], "ftypM4P "),
    header("ID3", [4, 0, 0]),
    header([0xff, 0xf1, 0x50]),
    header([0xff, 0xf9]),
    header([0xff, 0xf0]),
    header([0xff, 0xf8]),
    header([0xff, 0xfb, 0x90]),
    header([0xff, 0xf3]),
    header([0xff, 0xe3]),
    header([0xff, 0xfa]),
    header([0xff, 0xff]),
    header([0xff, 0xe2]),
    header([0xff, 0xe7]),
  ].map(soundMime)).toEqual([
    "audio/wav", "audio/aiff", "audio/aiff", "audio/flac", "audio/ogg", "audio/mp4", "audio/mp4", "audio/mp4", "audio/mpeg",
    "audio/aac", "audio/aac", "audio/aac", "audio/aac",
    "audio/mpeg", "audio/mpeg", "audio/mpeg", "audio/mpeg", "audio/mpeg", "audio/mpeg", "audio/mpeg",
  ]);
});

test("other files, and files that only look partly like sound, are not taken for sound", () => {
  expect([
    header("RIFF", [1, 2, 3, 4], "WEBPVP8 "),
    header("RIFX", [1, 2, 3, 4], "WAVE"),
    header("FORM", [0, 0, 0, 9], "ILBM"),
    header("FORX", [0, 0, 0, 9], "AIFF"),
    header("fLaX"),
    header("OggX"),
    header([0, 0, 0, 32], "ftypM4V "),
    header([0, 0, 0, 32], "ftypisom"),
    header([0, 0, 0, 32], "ftipM4A "),
    header("ID4"),
    header([0xff, 0xd8, 0xff]),
    header([0xff, 0xe0]),
    header([0xff, 0xe1]),
    header([0xff, 0xe8]),
    header([0xff, 0xef]),
    header([0xfe, 0xfb]),
    header([0xff]),
    header("hello there"),
    Buffer.alloc(0),
  ].map(soundMime)).toEqual(Array.from({ length: 19 }, () => undefined));
});

describe("a sound made into an MP3", () => {
  const ffmpeg = (run: () => { exit: number; sound: string }) => spyOn(Bun, "spawn").mockImplementation((() => {
    const { exit, sound } = run();
    return { stdout: new Response(sound).body, exited: Promise.resolve(exit) };
  }) as never);

  test("is what ffmpeg writes from the file's first sound when it ends well, even a single byte, and nothing when it writes nothing or fails", async () => {
    const outcomes = [{ exit: 0, sound: "mp3!" }, { exit: 0, sound: "m" }, { exit: 0, sound: "" }, { exit: 1, sound: "mp3!" }];
    let next = 0;
    const spawn = ffmpeg(() => outcomes[next++] ?? { exit: 1, sound: "" });
    try {
      const sounds = [];
      for (let n = 0; n < outcomes.length; n += 1) sounds.push((await soundAsMp3("voice.ogg"))?.toString());
      expect(sounds).toStrictEqual(["mp3!", "m", undefined, undefined]);
      expect(spawn.mock.calls[0]?.[0]).toEqual(["ffmpeg", "-nostdin", "-loglevel", "error", "-protocol_whitelist", "file", "-i", "voice.ogg", "-map", "0:a:0", "-c:a", "libmp3lame", "-b:a", "128k", "-f", "mp3", "-"]);
    } finally {
      spawn.mockRestore();
    }
  });

  test("is nothing when ffmpeg can't be started, and a stop is passed on instead", async () => {
    const spawn = ffmpeg(() => {
      throw new Error("ffmpeg: not found");
    });
    try {
      expect(await soundAsMp3("voice.ogg")).toBeUndefined();
      const stop = new AbortController();
      stop.abort(new Error("the reply was stopped"));
      expect(await rejectionOf(soundAsMp3("voice.ogg", stop.signal))).toBe(stop.signal.reason);
    } finally {
      spawn.mockRestore();
    }
  });
});

describe("a sound for browsers to play", () => {
  const HEADS = {
    "song.mp3": header("ID3", [4, 0, 0]), "song.m4a": header([0, 0, 0, 32], "ftypM4A "), "song.wav": header("RIFF", [1, 2, 3, 4], "WAVEfmt "), "song.flac": header("fLaC"),
    "song.ogg": header("OggS"), "song.aiff": header("FORM", [0, 0, 0, 9], "AIFF"), "song.aac": header([0xff, 0xf1, 0x50]),
  };

  async function folder(): Promise<string> {
    const dir = testTmp(`sounds-${crypto.randomUUID()}`);
    await mkdir(dir, { recursive: true });
    return dir;
  }

  test("is the file itself when it is an MP3, M4A, WAV or FLAC of at most 64 MiB, and else an MP3 made from it", async () => {
    const dir = await folder();
    for (const [name, head] of Object.entries(HEADS)) await writeFile(join(dir, name), head);
    for (const [name, size] of [["limit.wav", MAX_SENT_AUDIO_BYTES], ["over.wav", MAX_SENT_AUDIO_BYTES + 1]] as const) {
      await writeFile(join(dir, name), HEADS["song.wav"]);
      await truncate(join(dir, name), size);
    }
    const spawn = spyOn(Bun, "spawn").mockImplementation((() => ({ stdout: new Response("mp3!").body, exited: Promise.resolve(0) })) as never);
    try {
      const played = async (name: string) => {
        const { mime, data } = await playableSound(new Texts(), join(dir, name));
        return [mime, data.length === 4 ? data.toString() : data.length];
      };
      expect(await Promise.all([...Object.keys(HEADS), "limit.wav", "over.wav"].map(played))).toEqual([
        ["audio/mpeg", 6], ["audio/mp4", 12], ["audio/wav", 16], ["audio/flac", "fLaC"],
        ["audio/mpeg", "mp3!"], ["audio/mpeg", "mp3!"], ["audio/mpeg", "mp3!"],
        ["audio/wav", MAX_SENT_AUDIO_BYTES], ["audio/mpeg", "mp3!"],
      ]);
    } finally {
      spawn.mockRestore();
    }
  });

  test("is refused when it can't be made into an MP3, or when the file holds no sound after all", async () => {
    const dir = await folder();
    await writeFile(join(dir, "song.ogg"), HEADS["song.ogg"]);
    await writeFile(join(dir, "words.mp3"), "just some words");
    const spawn = spyOn(Bun, "spawn").mockImplementation(() => { throw new Error("ffmpeg: not found"); });
    try {
      const refusal = async (name: string) => String(await rejectionOf(playableSound(new Texts(), join(dir, name))));
      expect([await refusal("song.ogg"), await refusal("words.mp3")]).toEqual([
        `Error: ${join(dir, "song.ogg")}: audio/ogg, 4 bytes; failed to transcode to MP3 (ffmpeg missing or decode failed)`,
        "Error: unsupported format (expected PNG, JPEG, GIF, WebP, MP4, WebM, or audio)",
      ]);
    } finally {
      spawn.mockRestore();
    }
  });
});
