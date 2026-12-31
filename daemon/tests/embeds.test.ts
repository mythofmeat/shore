import { expect, test } from "bun:test";

import { embedName, embedsIn, imageEmbed, pictureText, splitText } from "../src/engine/embeds.ts";
import { unsentNotice } from "../src/engine/prompt.ts";
import { Texts } from "../src/texts/texts.ts";

test("a message's picture embeds are its wikilink and local Markdown images, in the order written", () => {
  const text = [
    "first ![[lighthouse]] then",
    "",
    "![[art/2026-01-01-harbor.png|at dusk]] and ![[boat.png|300]]",
    "",
    "![the gull](sketches/gull%20one.png) ![remote](https://example.com/x.png) ![](//cdn/x.png)",
  ].join("\n");
  expect(embedsIn(text).map(({ source, target, label, wikilink }) => ({ source, target, label, wikilink }))).toEqual([
    { source: "![[lighthouse]]", target: "lighthouse", label: undefined, wikilink: true },
    { source: "![[art/2026-01-01-harbor.png|at dusk]]", target: "art/2026-01-01-harbor.png", label: "at dusk", wikilink: true },
    { source: "![[boat.png|300]]", target: "boat.png", label: undefined, wikilink: true },
    { source: "![the gull](sketches/gull%20one.png)", target: "sketches/gull one.png", label: "the gull", wikilink: false },
  ]);
  for (const embed of embedsIn(text)) expect(text.slice(embed.at, embed.at + embed.source.length)).toBe(embed.source);
});

test("embeds in code, escaped embeds and plain links are left as text", () => {
  const text = "`![[inline]]`\n\n```\n![[fenced]]\n```\n\n\\![[escaped]] [[link]] ![[real]]";
  expect(embedsIn(text).map((embed) => embed.source)).toEqual(["![[real]]"]);
  expect(embedsIn("no pictures here")).toEqual([]);
});

test("an embed inside a block-level tag is an embed like any other, unless it is code", () => {
  for (const text of [
    "<sendMessage>\n![[lighthouse]]\n</sendMessage>",
    "<sendMessage>\nThe lamp tonight\n![[lighthouse]]\n</sendMessage>",
    "<sendMessage>\n![[lighthouse]]\n\nAnd the lamp tonight\n</sendMessage>",
    "A note to myself.\n\n<sendMessage>\n![[lighthouse]]\n</sendMessage>",
    "<div>\n![[lighthouse]]\n</div>",
  ]) {
    expect(embedsIn(text).map((embed) => embed.source)).toEqual(["![[lighthouse]]"]);
    expect(pictureText(text, [{ embed: "![[lighthouse]]", name: "lighthouse.png" }])).toBe(text.replace("![[lighthouse]]", "[picture: lighthouse.png]"));
  }
  expect(embedsIn("<sendMessage>\n`![[lighthouse]]`\n</sendMessage>")).toEqual([]);
});

test("a text node splits around its embeds, matching the source even when an escaped copy comes first", () => {
  const parts = splitText("![[x]] and ![[x]] end", "\\![[x]] and ![[x]] end");
  expect(parts.map((part) => typeof part === "string" ? part : part.source)).toEqual(["![[x]] and ", "![[x]]", " end"]);
  expect(splitText("plain", "plain")).toEqual(["plain"]);
});

test("picture text names what was sent and what was not, by position", () => {
  const text = "`![[lighthouse]]` look ![[lighthouse]] and ![[gone]] and ![[Some Note]]";
  const images = [
    { path: "/data/media/q/sent/a.png", embed: "![[lighthouse]]", name: "2026-01-01-lighthouse.png" },
    { path: "", embed: "![[gone]]", problem: "no picture matches" },
  ];
  expect(pictureText(text, images)).toBe("`![[lighthouse]]` look [picture: 2026-01-01-lighthouse.png] and [picture not sent: gone] and ![[Some Note]]");
  expect(pictureText(text, [])).toBe(text);
  expect(embedName(embedsIn("![[art/sea/gull.png]]")[0] ?? { source: "", target: "", label: undefined, wikilink: true, at: 0 })).toBe("gull.png");
});

test("picture text calls a video a video and audio audio, however it was named", () => {
  const text = "![[clip]] ![[loop.webm]] ![[too-big.mp4]] ![[gone]] ![[song]] ![[broken.ogg]]";
  const images = [
    { path: "/data/media/q/sent/a.mp4", embed: "![[clip]]", name: "clip.bin" },
    { path: "/data/media/q/sent/b.webm", embed: "![[loop.webm]]", name: "loop.webm" },
    { path: "", embed: "![[too-big.mp4]]", problem: "over the limit" },
    { path: "", embed: "![[gone]]", problem: "no file matches" },
    { path: "/data/media/q/sent/c.mp3", embed: "![[song]]", name: "song.ogg" },
    { path: "", embed: "![[broken.ogg]]", problem: "failed to transcode" },
  ];
  expect(pictureText(text, images)).toBe("[video: clip.bin] [video: loop.webm] [video not sent: too-big.mp4] [picture not sent: gone] [audio: song.ogg] [audio not sent: broken.ogg]");
});

test("the notice lists each unsent picture once", () => {
  const unsent = { path: "", embed: "![[gone]]", problem: "no picture matches; did you mean ![[gone2.png]]?" };
  const sent = { path: "/x.png", embed: "![[ok]]", name: "ok.png" };
  const attached = { path: "/y.png", embed: undefined };
  expect(unsentNotice(new Texts(), [sent])).toBeUndefined();
  expect(unsentNotice(new Texts(), [unsent, unsent, sent, attached])).toBe(
    "[These images in your last message were not sent:\n- ![[gone]]: no picture matches; did you mean ![[gone2.png]]?]",
  );
});

test("an embed is escaped by an odd run of backslashes before it, and an empty label is no label", () => {
  expect([1, 2, 3, 4].map((slashes) => embedsIn(`${"\\".repeat(slashes)}![[a]]`).length)).toEqual([0, 1, 0, 1]);
  expect(embedsIn("![[a.png|]]")[0]?.label).toBeUndefined();
  expect(embedsIn("![x](photo%zz.png)")[0]?.target).toBe("photo%zz.png");
});

test("text is split around embeds without empty pieces between or after them", () => {
  const pieces = (text: string) => splitText(text, text).map((part) => (typeof part === "string" ? part : part.source));
  expect(pieces("![[a]]![[b]]")).toEqual(["![[a]]", "![[b]]"]);
  expect(pieces("x ![[a]]")).toEqual(["x ", "![[a]]"]);
});

test("each picture is named where it sits: shown when named without a problem, otherwise marked not sent", () => {
  const text = "![[a.png]] then ![[b.png]] then ![[c.png]] and ![[d.png]]";
  expect(pictureText(text, [
    { embed: "![[a.png]]", name: "a.png", path: "/x/a.png" },
    { embed: "![[b.png]]", name: "b.png", problem: "too big" },
    { embed: "![[c.png]]", name: "c.png", problem: null },
    { embed: "![[d.png]]" },
  ])).toBe("[picture: a.png] then [picture not sent: b.png] then [picture: c.png] and [picture not sent: d.png]");
});

test("a shown text whose links don't line up with its source is kept whole", () => {
  expect(splitText("see ![[a]]", "see ![[a]] and ![[b]]")).toEqual(["see ![[a]]"]);
});

test("a Markdown picture with no words for it has no label, whether its alt is empty or missing", () => {
  expect(embedsIn("see ![](lamp.png)").map((embed) => embed.label)).toStrictEqual([undefined]);
  expect(imageEmbed("![](lamp.png)", { url: "lamp.png", alt: null, position: { start: { offset: 0 }, end: { offset: 13 } } })?.label).toBeUndefined();
  expect(imageEmbed("![](https://example.com/x.png)", { url: "https://example.com/x.png", alt: "far", position: { start: { offset: 0 }, end: { offset: 31 } } })).toBeUndefined();
});
