import { describe, expect, test } from "bun:test";

import type { ContentBlock } from "../src/engine/types.ts";
import {
  discoveredMediaInputs,
  isMediaType,
  limitRequestMedia,
  MAX_REQUEST_MEDIA_BASE64_CHARS,
  mediaFromTool,
  mediaSupportFor,
  NO_MEDIA,
  takesMedia,
  toolResultMedia,
  type MediaBlock,
  type MediaSupport,
} from "../src/llm/media_support.ts";
import type { SidecarRequest, WireMessage } from "../src/llm/types.ts";
import { Texts } from "../src/texts/texts.ts";

const media = (media_type: string, data = "AAAA"): MediaBlock => ({ type: "media", source: { type: "base64", media_type, data } });

function request(messages: WireMessage[], support?: MediaSupport): SidecarRequest {
  return { sdk: "gemini", model: "gemini-3-flash", api_key: "k", max_tokens: 8, reasoning_replay: "all", messages, ...(support === undefined ? {} : { media: support }) };
}

const heard = (blocks: ContentBlock[]): WireMessage => ({ role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: blocks }] });

describe("which models take sound and video", () => {
  test("Gemini models on the Gemini API take both, other models there neither", () => {
    expect(mediaSupportFor("gemini", "gemini-3-pro-preview")).toEqual({
      sound: ["audio/mpeg", "audio/wav", "audio/aiff", "audio/aac", "audio/ogg", "audio/flac"],
      video: ["video/mp4", "video/webm"],
    });
    expect(mediaSupportFor("gemini", "gemma-3-27b-it")).toBe(NO_MEDIA);
  });

  test("OpenAI's audio models take MP3 and WAV, by name unless discovery says otherwise, and no video", () => {
    const sound = { sound: ["audio/mpeg", "audio/wav"], video: [] };
    expect(mediaSupportFor("openai", "gpt-audio-mini")).toEqual(sound);
    expect(mediaSupportFor("openai", "gpt-5.2")).toBe(NO_MEDIA);
    expect(mediaSupportFor("openai", "gpt-5.2", { sound: true, video: true })).toEqual(sound);
    expect(mediaSupportFor("openai", "gpt-audio", { sound: false, video: false })).toBe(NO_MEDIA);
  });

  test("NanoGPT and OpenRouter go by what their model lists say", () => {
    expect(mediaSupportFor("nanogpt", "some-audio-model")).toBe(NO_MEDIA);
    expect(mediaSupportFor("nanogpt", "m", { sound: true, video: true })).toEqual({ sound: ["audio/mpeg", "audio/wav"], video: [] });
    expect(mediaSupportFor("openrouter", "google/gemini-4-neon")).toEqual({ sound: [], video: [] });
    expect(mediaSupportFor("openrouter", "m", { sound: true, video: false })).toEqual({
      sound: ["audio/mpeg", "audio/wav", "audio/aiff", "audio/aac", "audio/ogg", "audio/flac", "audio/mp4"],
      video: [],
    });
    expect(mediaSupportFor("openrouter", "m", { sound: false, video: true })).toEqual({ sound: [], video: ["video/mp4", "video/webm"] });
  });

  test("Claude, the harnesses and the other providers take neither", () => {
    for (const sdk of ["anthropic", "claude_agent", "agy", "zai", "deepseek", "moonshot"] as const) expect(mediaSupportFor(sdk, "gemini-audio")).toBe(NO_MEDIA);
  });

  test("a model list's input modalities say whether a model hears and watches, and a list without them says nothing", () => {
    expect(discoveredMediaInputs({ architecture: { input_modalities: ["text", "audio"] } })).toEqual({ sound: true, video: false });
    expect(discoveredMediaInputs({ architecture: { input_modalities: ["video"] } })).toEqual({ sound: false, video: true });
    expect([discoveredMediaInputs({ architecture: {} }), discoveredMediaInputs({}), discoveredMediaInputs(null), discoveredMediaInputs(undefined)]).toEqual([undefined, undefined, undefined, undefined]);
  });

  test("a type is taken when the model's list for its kind has it", () => {
    const support = mediaSupportFor("openai", "gpt-audio");
    expect([takesMedia(support, "audio/wav"), takesMedia(support, "audio/ogg"), takesMedia(support, "video/mp4")]).toEqual([true, false, false]);
    expect([isMediaType("audio/ogg"), isMediaType("video/webm"), isMediaType("image/png")]).toEqual([true, true, false]);
  });

  test("a tool's sound and video are found among its result's blocks, and before each goes a label saying whose they are", () => {
    const sound = media("audio/wav");
    expect(toolResultMedia([{ type: "text", text: "hi" }, sound])).toEqual([sound]);
    expect(toolResultMedia("text only")).toEqual([]);
    const texts = new Texts();
    expect(mediaFromTool(texts, sound, "read", "t1")).toBe("Audio from tool read (tool_call_id: t1):");
    expect(mediaFromTool(texts, media("video/mp4"), "read", "t1")).toBe("Video from tool read (tool_call_id: t1):");
  });
});

describe("sound and video on their way to a provider", () => {
  test("a request whose sound and video the model takes goes as it is", () => {
    const plain = request([{ role: "user", content: [{ type: "text", text: "hi" }] }]);
    expect(limitRequestMedia(plain)).toBe(plain);
    const fine = request([heard([media("audio/wav")])], mediaSupportFor("gemini", "gemini-3-flash"));
    expect(limitRequestMedia(fine)).toBe(fine);
  });

  test("what the model doesn't take is told in its place, in a tool's result or a message, and the rest stays", () => {
    const said: WireMessage = { role: "assistant", content: [{ type: "text", text: "listening" }] };
    const original: WireMessage[] = [
      said,
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t0", content: "plain" }, { type: "text", text: "and" }, media("video/webm")] },
      heard([{ type: "text", text: "clip.ogg: audio/ogg" }, media("audio/ogg"), media("audio/wav")]),
    ];
    const limited = limitRequestMedia({ ...request(original, mediaSupportFor("openai", "gpt-audio")), sdk: "openai", model: "gpt-audio" });
    expect(limited.messages).toEqual([
      said,
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t0", content: "plain" }, { type: "text", text: "and" }, { type: "text", text: "[video omitted: video/webm, openai/gpt-audio does not accept it]" }] },
      heard([{ type: "text", text: "clip.ogg: audio/ogg" }, { type: "text", text: "[audio omitted: audio/ogg, openai/gpt-audio does not accept it]" }, media("audio/wav")]),
    ]);
    expect(limitRequestMedia({ ...request([heard([media("audio/wav")])]), provider_key: "google" }).messages).toEqual([heard([{ type: "text", text: "[audio omitted: audio/wav, google/gemini-3-flash does not accept it]" }])]);
    expect(limitRequestMedia(request([heard([media("audio/wav")])])).messages).toEqual([heard([{ type: "text", text: "[audio omitted: audio/wav, gemini/gemini-3-flash does not accept it]" }])]);
    const silent = { ...request([heard([media("audio/wav")])]), texts: Texts.from({ media_omitted: "" }) };
    expect(limitRequestMedia(silent).messages).toEqual([heard([])]);
  });

  test("only the newest sound and video that fit the request's budget go, older ones are told in their place", () => {
    const support = mediaSupportFor("gemini", "gemini-3-flash");
    const half = Buffer.alloc(15_000_000).toString("base64").length;
    const exact = request([heard([media("audio/wav", "A".repeat(half))]), heard([media("audio/wav", "B".repeat(half))])], support);
    expect(limitRequestMedia(exact)).toBe(exact);
    const over = request([heard([media("audio/wav", "A".repeat(half))]), heard([media("audio/wav", "B".repeat(half + 1))])], support);
    const limited = limitRequestMedia(over);
    expect(limited.messages[0]).toEqual(heard([{ type: "text", text: `[audio omitted: audio/wav, only the newest audio and video (up to ${String(MAX_REQUEST_MEDIA_BASE64_CHARS)} base64 characters total) are sent per request]` }]));
    expect(limited.messages[1]).toEqual(over.messages[1]);
  });
});
