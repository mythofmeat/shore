import { expect, test } from "bun:test";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { browserAssets } from "../src/web/assets.generated.ts";
import { chosenCoding, type ContentCoding } from "../src/web/encoding.ts";

const both = new Map<ContentCoding, true>([["br", true], ["gzip", true]]);
const gzipOnly = new Map<ContentCoding, true>([["gzip", true]]);

test.each([
  ["what browsers send", "gzip, deflate, br, zstd", both, "br"],
  ["brotli when it is listed second", "gzip, br", both, "br"],
  ["names in any case", "GZIP, BR", both, "br"],
  ["gzip when brotli isn't accepted", "gzip, deflate", both, "gzip"],
  ["gzip when brotli isn't offered", "gzip, br", gzipOnly, "gzip"],
  ["a weight of one", "gzip;q=1", both, "gzip"],
  ["brotli when both weigh one, written or not", "gzip, br;q=1", both, "br"],
  ["a lower weight, as long as it is above zero", "gzip;q=0.5", both, "gzip"],
  ["the heavier of two weights", "br;q=0.4, gzip;q=0.6", both, "gzip"],
  ["a weight after another parameter", "br;level=1;q=0.5", both, "br"],
  ["any coding for a star", "*", both, "br"],
  ["a named coding over the star", "br;q=0, *", both, "gzip"],
  ["nothing for a star of weight zero", "*;q=0", both, undefined],
  ["nothing when every coding is refused", "br;q=0, gzip;q=0", both, undefined],
  ["nothing for a weight that isn't a number", "gzip;q=often", both, undefined],
  ["nothing for identity", "identity", both, undefined],
  ["nothing without the header", null, both, undefined],
  ["nothing when nothing is offered", "gzip, br", new Map<ContentCoding, true>(), undefined],
] as const)("an Accept-Encoding header picks %s", (_, header, offered, chosen) => {
  expect(chosenCoding(header, offered)).toBe(chosen);
});

test("every text asset carries brotli and gzip copies of its body, and fonts carry none", () => {
  const assets = Object.values(browserAssets);
  const fonts = assets.filter((asset) => asset.encoding === "base64");
  const texts = assets.filter((asset) => asset.encoding === undefined && asset.body.length > 1000);
  expect([fonts.length > 0, texts.length > 0]).toEqual([true, true]);
  for (const font of fonts) expect([font.br, font.gzip]).toEqual([undefined, undefined]);
  for (const text of texts) {
    expect(brotliDecompressSync(Buffer.from(text.br ?? "", "base64")).toString()).toBe(text.body);
    expect(gunzipSync(Buffer.from(text.gzip ?? "", "base64")).toString()).toBe(text.body);
  }
});
