import { expect, test } from "bun:test";

import { defaultImagesConfig, imageSettingsFor } from "../src/config/app.ts";
import type { ContentBlock } from "../src/engine/types.ts";
import { base64ImageDimensions } from "../src/llm/image_dimensions.ts";
import { limitRequestImages } from "../src/llm/prepare_images.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import { sizedImage } from "./support/sized_image.ts";

test("with no images config, every picture goes at most 2000 pixels a side and 750 kB, in its own format, PNGs at zlib level 6 in full colour", () => {
  expect((["read", "upload", "mcp"] as const).map((origin) => imageSettingsFor(defaultImagesConfig(), origin))).toStrictEqual(
    Array.from({ length: 3 }, () => ({ max_tokens: 0, max_edge: 2000, format: "keep", quality: 85, png_compression: 6, png_palette: false, max_bytes: 750_000 })),
  );
});

test("a picture goes to Claude at the same size however many a request carries, so what was already sent never changes", async () => {
  const wide = async (width: number): Promise<ContentBlock> => ({ type: "image", source: { type: "base64", media_type: "image/png", data: (await sizedImage(width, 10)).toString("base64") } });
  const pictures = [await wide(2576), await wide(3100)];
  const widths = async (count: number, over: Partial<SidecarRequest> = {}): Promise<Set<number | undefined>> => {
    const request: SidecarRequest = {
      sdk: "anthropic", model: "claude-opus-5-6", api_key: "test", max_tokens: 64, reasoning_replay: "all",
      messages: [{ role: "user", content: [...Array.from({ length: count }, () => pictures).flat(), { type: "text", text: "look" }] }], ...over,
    };
    const sent = (await limitRequestImages(request)).messages.flatMap((message) => message.content);
    return new Set(sent.flatMap((block) => (block.type === "image" ? [base64ImageDimensions(block.source.data)?.width] : [])));
  };

  expect(await widths(1)).toEqual(new Set([2576, 3000]));
  expect(await widths(11)).toEqual(new Set([2576, 3000]));
  expect(await widths(11, { sdk: "gemini", model: "gemini-4-pro" })).toEqual(new Set([2576, 3100]));
  expect(await widths(1, { sdk: "claude_agent" })).toEqual(new Set([2000]));
});
