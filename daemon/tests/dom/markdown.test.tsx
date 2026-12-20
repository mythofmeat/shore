import { expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { firstRender, Markdown, markdownBlocks } from "../../src/browser/markdown.tsx";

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
  const table = html("| A | B |\n| --- | ---: |\n| 1 | 2 |");
  expect(table).toContain("<table><thead><tr><th>A</th><th style=\"text-align:right\">B</th></tr></thead><tbody><tr><td>1</td><td style=\"text-align:right\">2</td></tr></tbody></table>");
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
