import { expect, test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { firstRender, Markdown, markdownBlocks, safeHref } from "../../src/browser/markdown.tsx";
import { Pictures, unplacedPictures } from "../../src/browser/pictures.tsx";

const html = (text: string) => renderToStaticMarkup(<Markdown text={text} />);
const shown = (blocks: ReactNode[]) => renderToStaticMarkup(<>{blocks}</>);
const keys = (blocks: ReactNode[]) => blocks.map((block) => (block as { key: string | null }).key);

test("streamed text settles every block before the one still being written, and later text reuses what settled", () => {
  const first = markdownBlocks("# h\nb\nc");
  expect([first.settled.text, shown(first.settled.blocks), shown(first.blocks)]).toEqual(["# h\n", "<h3>h</h3>", "<h3>h</h3><p>b\nc</p>"]);

  const second = markdownBlocks("# h\nb\nc\n\nd\n\ne", first.settled);
  expect([second.blocks[0] === first.settled.blocks[0], second.settled.text, shown(second.settled.blocks), shown(second.blocks)]).toEqual([
    true, "# h\nb\nc\n\n", "<h3>h</h3><p>b\nc</p>", "<h3>h</h3><p>b\nc</p><p>d</p><p>e</p>",
  ]);
  const third = markdownBlocks("# h\nb\nc\n\nd\n\ne\n\nf", second.settled);
  expect([shown(third.blocks), new Set(keys(third.blocks)).size]).toEqual(["<h3>h</h3><p>b\nc</p><p>d</p><p>e</p><p>f</p>", 5]);

  expect([markdownBlocks("a\nb").settled, markdownBlocks("one line").settled]).toEqual([{ text: "", blocks: [] }, { text: "", blocks: [] }]);
  const edited = markdownBlocks("x\n\ny", first.settled);
  expect([shown(edited.blocks), edited.settled.text]).toEqual(["<p>x</p><p>y</p>", ""]);
});

test("a link definition anywhere in streamed text sends the whole text back through the parser, and nothing settles while one is there", () => {
  const before = markdownBlocks("[foo] ok\n\nmore\n");
  expect([before.settled.text, shown(before.blocks)]).toEqual(["[foo] ok\n\n", "<p>[foo] ok</p><p>more</p>"]);
  const after = markdownBlocks("[foo] ok\n\nmore\n\n[foo]: https://example.com\n\nlast", before.settled);
  expect([shown(after.blocks), after.settled]).toEqual(["<p><span>foo</span> ok</p><p>more</p><p>last</p>", { text: "", blocks: [] }]);
});

test("each kind of block renders as its own element, headings start at h3 and stop at h6, code blocks have a copy header, and GFM tables/strikethrough/tasks work", () => {
  expect([
    "##### five", "> quoted", "3. three\n4. four", "- one\n- two", "---", "one  \ntwo", "a `tick` here", "~~old~~",
  ].map(html)).toEqual([
    '<div class="prose"><h6>five</h6></div>',
    '<div class="prose"><blockquote><p>quoted</p></blockquote></div>',
    '<div class="prose"><ol start="3"><li>three</li><li>four</li></ol></div>',
    '<div class="prose"><ul><li>one</li><li>two</li></ul></div>',
    '<div class="prose"><hr/></div>',
    '<div class="prose"><p>one<br/>two</p></div>',
    '<div class="prose"><p>a <code>tick</code> here</p></div>',
    '<div class="prose"><p><span><del>old</del></span></p></div>',
  ]);
  const code = html("```js\nx\n```");
  expect(code).toContain('class="code-block"');
  expect(code).toContain('<span class="code-lang">js</span>');
  expect(code).toContain('<code data-language="js" style="--code-digits:1"><span class="code-line">x</span></code>');
});

test("a table keeps each column's side, a bar escaped in a cell, what a cell holds and as many cells as its head, and what is no table stays words", () => {
  const cells = (text: string) => [...html(text).matchAll(/<(t[hd])(?: style="text-align:(\w+)")?>(.*?)<\/\1>/g)].map(([, tag, side, inner]) => [tag, side, inner]);
  expect(cells("| A | B | C | D |\n| --- | ---: | :--- | :---: |\n| 1 | a \\| b | `c` | |\n| only |")).toEqual([
    ["th", undefined, "A"], ["th", "right", "B"], ["th", "left", "C"], ["th", "center", "D"],
    ["td", undefined, "1"], ["td", "right", "a | b"], ["td", "left", "<code>c</code>"], ["td", "center", ""],
    ["td", undefined, "only"], ["td", "right", ""], ["td", "left", ""], ["td", "center", ""],
  ]);
  expect(cells("A | B\n--- | ---\n- one | ends \\|")).toEqual([["th", undefined, "A"], ["th", undefined, "B"]]);
  expect(cells("A | B\n--- | ---\n1 | ends \\|")).toEqual([["th", undefined, "A"], ["th", undefined, "B"], ["td", undefined, "1"], ["td", undefined, "ends |"]]);
  expect(cells("| A | B |\n| --- | --- |\n| # one | - two |")).toEqual([["th", undefined, "A"], ["th", undefined, "B"], ["td", undefined, "<h3>one</h3>"], ["td", undefined, "<ul><li>two</li></ul>"]]);
  expect(["A | B\nC | D", "A | B | C\n--- | ---"].map(html)).toEqual(['<div class="prose"><p>A | B\nC | D</p></div>', '<div class="prose"><p>A | B | C\n--- | ---</p></div>']);
});

test("a bare address is a link without the full stop after it, and struck words keep the links in them", () => {
  const link = (url: string) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`;
  expect(["see https://a.example/x_(y). Then http://b.example, ok", "~~old https://a.example~~ and ~~gone~~", "no links ~ here"].map(html)).toEqual([
    `<div class="prose"><p><span>see ${link("https://a.example/x_(y)")}. Then ${link("http://b.example")}, ok</span></p></div>`,
    `<div class="prose"><p><span><del><span>old ${link("https://a.example")}</span></del> and <del>gone</del></span></p></div>`,
    '<div class="prose"><p>no links ~ here</p></div>',
  ]);
  const blocks = markdownBlocks("https://a.example https://b.example ~~c~~").blocks as { props: { children: { props: { children: [{ key: string | null }[]] } }[] } }[];
  const linked = blocks[0]?.props.children[0]?.props.children[0].flatMap((part) => part.key ?? []);
  expect([linked?.length, new Set(linked).size]).toEqual([3, 3]);
});

test("a task shows whether it is done, with the words, code and list after its box", () => {
  const box = (label: string, checked: string) => `<input type="checkbox" class="task-check" readOnly="" tabindex="-1" aria-label="${label}"${checked}/>`;
  const done = box("Completed task", ' checked=""');
  const open = box("Incomplete task", "");
  expect(["- [x] one", "- [X] `two` more", "- [ ] three **bold** `code`\n  - inner", "- [y] four", "- **[x] five**"].map(html)).toEqual([
    `<div class="prose"><ul><li class="task-item">${done}<span class="task-body">one</span></li></ul></div>`,
    `<div class="prose"><ul><li class="task-item">${done}<span class="task-body"><code>two</code> more</span></li></ul></div>`,
    `<div class="prose"><ul><li class="task-item">${open}<span class="task-body">three <strong>bold</strong> <code>code</code><ul><li>inner</li></ul></span></li></ul></div>`,
    '<div class="prose"><ul><li>[y] four</li></ul></div>',
    '<div class="prose"><ul><li><strong>[x] five</strong></li></ul></div>',
  ]);
  const images = [{ path: "/data/media/ada/sent/abc.png", embed: "![[lamp.png]]", name: "lamp.png" }];
  const withPicture = (text: string) => renderToStaticMarkup(<Pictures.Provider value={{ images, open: () => {}, live: false, shown: true }}><Markdown text={text} /></Pictures.Provider>).split("<img").length - 1;
  expect(["- [ ] ![[lamp.png]] and more", "- [ ] \\![[lamp.png]]"].map(withPicture)).toEqual([1, 0]);
});

test("a line break tag breaks the line, and any other tag is shown as written", () => {
  expect(["a<br>b", "a<i>b"].map(html)).toEqual(['<div class="prose"><p>a<br/>b</p></div>', '<div class="prose"><p>a&lt;i&gt;b</p></div>']);
});

test("each line of a code block is its own element, blank ones included, and the room for line numbers fits the last one", () => {
  expect(html("```\na\n\nb\n```")).toContain('<pre><code style="--code-digits:1"><span class="code-line">a\n</span><span class="code-line">\n</span><span class="code-line">b</span></code></pre>');
  const long = html(`\`\`\`\n${"x\n".repeat(1000)}\`\`\``);
  expect([long.includes("--code-digits:4"), long.split('class="code-line"').length - 1]).toEqual([true, 1000]);
});

test("a remote picture without words is a link named by its address, a reference link shows its words, and an escaped embed stays plain text", () => {
  expect(["![](https://example.com/p.png)", "![a pier](https://example.com/p.png)", "[foo] ok\n\n[foo]: https://example.com", "\\![[lamp.png]]"].map(html)).toEqual([
    '<div class="prose"><p><a href="https://example.com/p.png" target="_blank" rel="noopener noreferrer">https://example.com/p.png</a></p></div>',
    '<div class="prose"><p><a href="https://example.com/p.png" target="_blank" rel="noopener noreferrer">a pier</a></p></div>',
    '<div class="prose"><p><span>foo</span> ok</p></div>',
    '<div class="prose"><p>![[lamp.png]]</p></div>',
  ]);
});

test("a finished message's blocks are remembered for the 512 most recently shown, and a streaming one's never are", () => {
  const fill = (tag: string) => Array.from({ length: 512 }, (_, index) => firstRender(`${tag} ${String(index)}`));
  const first = fill("a");
  expect(firstRender("a 0")).toBe(first[0] as ReturnType<typeof firstRender>);
  firstRender("b");
  expect([firstRender("a 0") === first[0], firstRender("a 2") === first[2], firstRender("a 1") === first[1]]).toEqual([true, true, false]);

  const later = fill("c");
  renderToStaticMarkup(<Markdown text="still streaming" live />);
  const kept = firstRender("c 0") === later[0];
  renderToStaticMarkup(<Markdown text="finished" />);
  expect([kept, firstRender("c 2") === later[2], firstRender("c 1") === later[1]]).toEqual([true, true, false]);
});

test("markdown renders formatting but never raw HTML, unsafe links or remote images", () => {
  const rendered = renderToStaticMarkup(createElement(Markdown, { text: "*waves* **hi** `code`\n\n- one\n- two\n\n<img src=x onerror=alert(1)>\n\n[ok](https://example.com) [bad](javascript:alert(1)) ![pic](https://example.com/p.png)" }));
  expect(rendered).toContain("<em>waves</em>");
  expect(rendered).toContain("<strong>hi</strong>");
  expect(rendered).toContain("<code>code</code>");
  expect(rendered).toContain("<li>one</li>");
  expect(rendered).not.toContain("<img");
  expect(rendered).toContain("&lt;img src=x onerror=alert(1)&gt;");
  expect(rendered).toContain('href="https://example.com" target="_blank" rel="noopener noreferrer"');
  expect(rendered).not.toContain("javascript:");
  expect(rendered).toContain(">pic</a>");
  expect(safeHref(" mailto:a@b.c ")).toBe("mailto:a@b.c");
  expect(safeHref("data:text/html,x")).toBeUndefined();
  expect(renderToStaticMarkup(createElement(Markdown, { text: "# Title" }))).toContain("<h3>Title</h3>");
});

test("a sent picture inside a block-level tag shows in place, once, with the text around it formatted and the tag shown as text", () => {
  const text = "<sendMessage>\nThe *lamp* tonight\n![[lamp.png]]\n</sendMessage>";
  const images = [{ path: "/data/media/ada/sent/abc.png", embed: "![[lamp.png]]", name: "lamp.png" }];
  const rendered = renderToStaticMarkup(createElement(Pictures.Provider, { value: { images, open: () => {}, live: false, shown: true } }, createElement(Markdown, { text })));
  expect(rendered).toContain('src="/api/pictures/abc.png"');
  expect(rendered).toContain("<em>lamp</em>");
  expect(rendered).toContain("&lt;sendMessage&gt;");
  expect(rendered).not.toContain("![[");
  expect(unplacedPictures(images, [text])).toEqual([]);
});

test("a sent video has the browser's own player controls and loops inline without sound, which is what lets a phone start it without being asked", () => {
  const text = "![[clip.mp4]]";
  const images = [{ path: "/data/media/ada/sent/abc.mp4", embed: "![[clip.mp4]]", name: "clip.mp4", data: "UklGR123" }];
  const rendered = renderToStaticMarkup(createElement(Pictures.Provider, { value: { images, open: () => {}, live: false, shown: true } }, createElement(Markdown, { text })));
  const video = /<video[^>]*>/.exec(rendered)?.[0] ?? "";
  expect(video).toContain('src="/api/pictures/abc.mp4"');
  expect(video).toContain('poster="data:image/webp;base64,UklGR123"');
  for (const attribute of ["controls", "autoPlay", "loop", "muted", "playsInline"]) expect(video.toLowerCase()).toContain(attribute.toLowerCase());
  expect(rendered).not.toContain("<img");
  expect(rendered, "a button around the player would take the clicks meant for its controls").not.toContain("<button");
  const hidden = renderToStaticMarkup(createElement(Pictures.Provider, { value: { images, open: () => {}, live: false, shown: false } }, createElement(Markdown, { text })));
  expect(hidden).not.toContain("<video");
  expect(hidden).toContain("clip.mp4");
});
