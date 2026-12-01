import { expect, test } from "bun:test";

import type { ImageRef } from "../../src/protocol/ImageRef.ts";
import { acting, click, mount, useDom } from "./dom.ts";

useDom();

test("a sent video the browser cannot play gives way to its name, with the video icon and the reason", async () => {
  const { SentPicture } = await import("../../src/browser/pictures.tsx");
  const { Icon } = await import("../../src/browser/ui/icons.tsx");
  const clip: ImageRef = { path: "/data/media/ada/sent/abc.mp4", embed: "![[tide.mp4]]", name: "tide.mp4" };
  const view = await mount(<SentPicture image={clip} open={() => {}} />);
  const player = view.host.querySelector("video");
  expect(player?.getAttribute("src")).toBe("/api/pictures/abc.mp4");
  expect(player?.getAttribute("aria-label")).toBe("tide.mp4");
  expect(view.host.querySelector(".picture-name")).toBeNull();

  await acting(() => { player?.dispatchEvent(new Event("error")); });
  expect(view.host.querySelector("video")).toBeNull();
  const name = view.host.querySelector(".picture-name");
  expect(name?.textContent).toBe("tide.mp4");
  expect(name?.getAttribute("title")).toBe("This video can’t play here");
  const icon = await mount(<Icon name="video" size={14} />);
  expect(name?.querySelector("svg")?.outerHTML).toBe(icon.host.innerHTML);
});

test("only a picture with an embed, no problem and a stored file counts as sent, and its caption falls back to its name and then its file name", async () => {
  const { isSentPicture, pictureCaption } = await import("../../src/browser/pictures.tsx");
  const path = "/data/media/ada/sent/abc.png";
  expect([
    { embed: "![[a.png]]", path }, { embed: "![[a.png]]", problem: null, path }, { embed: "![[a.png]]", problem: "too large to send", path }, { embed: "![[a.png]]", path: "" }, { path },
  ].map((image) => isSentPicture(image))).toEqual([true, true, false, false, false]);
  expect([pictureCaption({ caption: "the pier", name: "a.png", path }), pictureCaption({ name: "a.png", path }), pictureCaption({ path })]).toEqual(["the pier", "a.png", "abc.png"]);
});

test("a full picture fits the window until it is clicked, then shows at its own size until it is clicked again", async () => {
  const { FullPicture } = await import("../../src/browser/pictures.tsx");
  const view = await mount(<FullPicture source="/api/pictures/abc.png" caption="the pier" />);
  const state = () => {
    const zoom = view.host.querySelector(".lightbox-frame > button");
    return [view.host.querySelector(".lightbox-frame")?.className, zoom?.getAttribute("aria-pressed"), zoom?.getAttribute("aria-label"), zoom?.querySelector("img")?.getAttribute("alt")];
  };
  const seen = [state()];
  await click(view.host.querySelector(".lightbox-zoom"));
  seen.push(state());
  await click(view.host.querySelector(".lightbox-zoom"));
  seen.push(state());
  const fitted = ["lightbox-frame ", "false", "Show the picture at full size", "the pier"];
  expect(seen).toEqual([fitted, ["lightbox-frame actual", "true", "Fit the picture to the window", "the pier"], fitted]);
});

test("an embed shows its sent picture, names one that is still sending or wasn't sent and says why, and outside a conversation stays as it was written", async () => {
  const { Pictures } = await import("../../src/browser/pictures.tsx");
  const { Markdown } = await import("../../src/browser/markdown.tsx");
  const { Icon } = await import("../../src/browser/ui/icons.tsx");
  const drawn = { image: (await mount(<Icon name="image" size={14} />)).host.innerHTML, video: (await mount(<Icon name="video" size={14} />)).host.innerHTML };
  const text = "![[lamp.png]] ![the pier](pier.png) ![[tide.mp4]] ![[gone.png]] ![[blank.png]]";
  const images: ImageRef[] = [
    { path: "/data/media/ada/sent/abc.png", embed: "![[lamp.png]]", name: "lamp.png", problem: null },
    { path: "/data/media/ada/sent/def.png", embed: "![the pier](pier.png)", name: "pier.png" },
    { path: "", embed: "![[gone.png]]", name: "gone.png", problem: "gone.png is larger than 10 MB" },
    { path: "", embed: "![[blank.png]]", name: "blank.png" },
  ];
  const seen = async (live: boolean) => {
    const view = await mount(<Pictures.Provider value={{ images, open: () => {}, live, shown: true }}><Markdown text={text} /></Pictures.Provider>);
    const parts = [...view.host.querySelectorAll(".picture, .picture-name")].map((part) => part.matches(".picture")
      ? [part.getAttribute("aria-label"), part.querySelector("img")?.getAttribute("src")]
      : [part.textContent, part.getAttribute("title"), part.querySelector("svg")?.outerHTML === drawn.video ? "video" : part.querySelector("svg")?.outerHTML === drawn.image ? "image" : "neither"]);
    await view.unmount();
    return parts;
  };
  const sent = [["Open lamp.png", "/api/pictures/abc.png"], ["Open pier.png", "/api/pictures/def.png"]];
  expect([await seen(false), await seen(true)]).toEqual([
    [...sent, ["tide.mp4", "This video was not sent", "video"], ["gone.png", "gone.png is larger than 10 MB", "image"], ["blank.png", "This picture was not sent", "image"]],
    [...sent, ["tide.mp4", "Sending…", "video"], ["gone.png", "gone.png is larger than 10 MB", "image"], ["blank.png", "Sending…", "image"]],
  ]);

  const outside = await mount(<Markdown text="![[lamp.png]] by ![the pier](pier.png)" />);
  expect(outside.host.textContent).toBe("![[lamp.png]] by the pier");
});
