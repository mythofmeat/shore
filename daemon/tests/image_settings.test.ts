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

test("a request carrying more than twenty pictures sends each at most 2000 pixels a side, while one with twenty keeps wider ones", async () => {
  const wide: ContentBlock = { type: "image", source: { type: "base64", media_type: "image/png", data: (await sizedImage(2100, 10)).toString("base64") } };
  const widths = async (count: number): Promise<Set<number | undefined>> => {
    const request: SidecarRequest = {
      sdk: "anthropic", model: "claude-opus-5-5", api_key: "test", max_tokens: 64, reasoning_replay: "all",
      messages: [{ role: "user", content: [...Array.from({ length: count }, () => wide), { type: "text", text: "look" }] }],
    };
    const sent = (await limitRequestImages(request)).messages.flatMap((message) => message.content);
    return new Set(sent.flatMap((block) => (block.type === "image" ? [base64ImageDimensions(block.source.data)?.width] : [])));
  };

  expect(await widths(20)).toEqual(new Set([2100]));
  expect(await widths(21)).toEqual(new Set([2000]));
});
