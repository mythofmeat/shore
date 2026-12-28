import { expect, test } from "bun:test";
import { chromeOf } from "../src/browser/chrome.ts";
import { liveTurn, type WorkspaceSnapshot } from "../src/browser/workspace.ts";
import { imageFilename, mediaSource } from "../src/browser/media.ts";
import { runInNewContext } from "node:vm";

function emptySnapshot(): WorkspaceSnapshot {
  return { characters: [], threads: [], operations: [], requests: [], messages: [], metadata: {}, streams: [], media: [], mediaLimited: false, activity: [], config: {}, error: "", status: "ready", detail: "", character: "ada", thread: "main", previousSegment: null, handover: null, segmentView: null, uncertain: [], opening: null, spendingRequestsFinished: 0, allThreads: [], halt: null, projects: [], reminders: [], running: [] };
}

const png = "iVBORw0K";

test("image sources allow raster data only and download names cannot escape their filename", () => {
  expect(mediaSource(png)).toBe(`data:image/png;base64,${png}`);
  expect(mediaSource("/9j/AA==")).toBe("data:image/jpeg;base64,/9j/AA==");
  expect(mediaSource("R0lGODAA")).toContain("image/gif");
  expect(mediaSource("UklGR123")).toContain("image/webp");
  for (const data of [null, undefined, "", "<script>", "https://host/image.png"]) expect(mediaSource(data)).toBeUndefined();
  for (const mime of ["image/svg+xml", "text/html", "image/png;url=evil"]) expect(mediaSource(png, mime)).toBeUndefined();
  expect(imageFilename("../private\\secret\u0000.svg", `data:image/png;base64,${png}`)).toBe(".._private_secret_.svg.png");
  expect(imageFilename("photo.jpg", "data:image/jpeg;base64,/9j/")).toBe("photo.jpg");
  expect(imageFilename("photo.JPEG", "data:image/jpeg;base64,/9j/")).toBe("photo.JPEG");
  expect(imageFilename("the.sea.jpeg", "data:image/webp;base64,UklGR"), "a smaller copy is named for what it is").toBe("the.sea.webp");
  expect(imageFilename("a b\u0000c\u007Fd\u001Fe", "data:image/png;base64,")).toBe("a b_c_d_e.png");
  expect(imageFilename("", "data:image/webp;base64,UklGR")).toBe("shore-image.webp");
  expect(imageFilename("a".repeat(1000), `data:image/png;base64,${png}`).length).toBe(184);
  expect(imageFilename("the sea", "/api/pictures/abc.mp4")).toBe("the sea.mp4");
  expect(imageFilename("clip.webm", "/api/pictures/abc.webm")).toBe("clip.webm");
});

test("the browser wire bundle runs with dynamic code generation disabled", async () => {
  const result = await Bun.build({
    entrypoints: [new URL("../src/browser/wire.ts", import.meta.url).pathname], target: "browser", format: "cjs", minify: true,
  });
  expect(result.success).toBe(true);
  const artifact = result.outputs.at(0);
  if (artifact === undefined) throw new Error("Missing browser bundle");
  const script = await artifact.text();
  const output: unknown = runInNewContext(`${script}; module.exports.parseServerFrame('{"type":"stream_chunk","text":"hello","content_type":"text"}');`, { TextEncoder, module: { exports: {} } }, { contextCodeGeneration: { strings: false, wasm: false }, timeout: 5000 });
  expect(output).toEqual({ kind: "known", message: { type: "stream_chunk", text: "hello", content_type: "text" } });
});

test("browser operation validators run without dynamic code generation", async () => {
  const bundle = await Bun.build({ entrypoints: [new URL("../src/browser/operation_validators.generated.js", import.meta.url).pathname], target: "browser", format: "cjs", minify: true });
  expect(bundle.success).toBe(true);
  const script = await bundle.outputs.at(0)?.text();
  expect(script).toBeDefined();
  const result: unknown = runInNewContext(`${script}; [module.exports.validOperationInput('history_page', {segment:2, before:40}), module.exports.validOperationInput('history_page', {before:'active'}), module.exports.validOperationResult('edit', {ref:'1', edited:true})];`, { TextEncoder, module: { exports: {} } }, { contextCodeGeneration: { strings: false, wasm: false }, timeout: 5000 });
  expect(result).toEqual([true, false, true]);
});

test("a streaming reply never reaches the parts of the page that don't show it", () => {
  const before = emptySnapshot();
  const chrome = chromeOf(undefined, before);
  const streaming = { ...before, streams: [liveTurn("key", "rid")], messages: [], activity: [{ id: 1, type: "stream_start", data: null, previewLimited: false }], metadata: {}, media: [], mediaLimited: true };
  expect(chromeOf(chrome, streaming)).toBe(chrome);
  const opened = { ...streaming, thread: "side" };
  expect(chromeOf(chrome, opened)).not.toBe(chrome);
  expect(chromeOf(chrome, opened).thread).toBe("side");
});
