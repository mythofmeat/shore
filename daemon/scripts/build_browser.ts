import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { WEB_CONTRACT, WEB_PROTOCOL } from "../src/web/contract.ts";
import { buildUi } from "./build_ui.ts";

const BROWSER = new URL("../src/browser/", import.meta.url);

export async function browserStyles(): Promise<string> {
  const styles = new URL("styles/", BROWSER);
  const group = async (folder: string) => (await readdir(new URL(folder, styles)).catch(() => [])).filter((file) => file.endsWith(".css")).sort().map((file) => `${folder}${file}`);
  const files = ["tokens.css", "base.css", ...await group("components/"), ...await group("themes/")];
  return (await Promise.all(files.map(async (file) => `/* ${file} */\n${await readFile(new URL(file, styles), "utf8")}`))).join("\n");
}

const LATIN = "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD";
const LATIN_EXT = "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF";
export const FONT_FACES = ["latin", "latin-ext"].flatMap((subset) => [
    { family: "Geist", file: `geist-${subset}-wght-normal.woff2`, style: "normal", weight: "100 900", range: subset === "latin" ? LATIN : LATIN_EXT },
    { family: "Geist Mono", file: `geist-mono-${subset}-wght-normal.woff2`, style: "normal", weight: "100 900", range: subset === "latin" ? LATIN : LATIN_EXT },
    ...["normal", "italic"].map((style) => ({ family: "Newsreader", file: `newsreader-${subset}-wght-${style}.woff2`, style, weight: "200 800", range: subset === "latin" ? LATIN : LATIN_EXT })),
]);

type Compressed = { br?: string; gzip?: string };
type Asset = { type: string; body: string; encoding?: "base64" } & Compressed;

function compressed(body: string): Compressed {
  const bytes = Buffer.from(body);
  const br = brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY, [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT, [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length } });
  const gzip = gzipSync(bytes, { level: constants.Z_BEST_COMPRESSION });
  return { ...(br.length < bytes.length ? { br: br.toString("base64") } : {}), ...(gzip.length < bytes.length ? { gzip: gzip.toString("base64") } : {}) };
}

function withCompressedCopies(assets: Record<string, Asset>, cacheFile: string | undefined): void {
  const cached = cacheFile !== undefined && existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, "utf8")) as Record<string, Compressed> : {};
  const kept: Record<string, Compressed> = {};
  for (const asset of Object.values(assets)) {
    if (asset.encoding !== undefined) continue;
    const key = createHash("sha256").update(asset.body).digest("hex");
    const copies = cached[key] ?? compressed(asset.body);
    kept[key] = copies;
    Object.assign(asset, copies);
  }
  if (cacheFile !== undefined) writeFileSync(cacheFile, JSON.stringify(kept));
}

async function bundle(entry: string, splitting: boolean, define: Record<string, string> = {}, format: "esm" | "iife" = "esm") {
  const result = await Bun.build({
    entrypoints: [new URL(entry, BROWSER).pathname], target: "browser", format, minify: true, splitting, naming: { entry: "[name].[ext]", chunk: "chunk-[hash].[ext]" },
    define: { SHORE_WEB_CONTRACT: JSON.stringify(WEB_CONTRACT), SHORE_WEB_PROTOCOL: String(WEB_PROTOCOL), "process.env.NODE_ENV": '"production"', ...define },
  });
  if (!result.success) throw new AggregateError(result.logs, "Browser build failed");
  const [main, ...chunks] = [...result.outputs.filter((item) => item.kind === "entry-point"), ...result.outputs.filter((item) => item.kind === "chunk")];
  if (main === undefined || main.path.split("/").pop() !== entry.replace(/\.tsx?$/, ".js")) throw new Error(`Missing browser bundle: ${entry}`);
  return { script: await main.text(), chunks: await Promise.all(chunks.map(async (chunk) => ({ file: chunk.path.split("/").pop() ?? "", body: await chunk.text() }))) };
}

const APP_BACKGROUND = "#111214";

export async function buildBrowserAssets(cacheFile?: string, uiCacheFile?: string): Promise<string> {
  const app = await bundle("main.tsx", true);
  const theme = await bundle("theme_boot.ts", false);
  if (theme.chunks.length !== 0) throw new Error("Expected a self-contained theme script");
  const javascript = app.script;
  const boot = theme.script;
  const name = (content: string | Uint8Array, prefix: string, extension: string) => `/assets/${prefix}-${createHash("sha256").update(content).digest("hex").slice(0, 16)}.${extension}`;
  const fonts: Record<string, Asset> = {};
  const faces: string[] = [];
  for (const face of FONT_FACES) {
    const bytes = new Uint8Array(await readFile(new URL(`fonts/${face.file}`, BROWSER)));
    const path = name(bytes, face.file.replace(/\.woff2$/, ""), "woff2");
    fonts[path] = { type: "font/woff2", body: Buffer.from(bytes).toString("base64"), encoding: "base64" };
    faces.push(`@font-face{font-family:"${face.family}";font-style:${face.style};font-weight:${face.weight};font-display:swap;src:url(${path}) format("woff2");unicode-range:${face.range}}`);
  }
  const icons: Record<string, Asset> = {};
  const icon = async (file: string, type: string): Promise<string> => {
    const bytes = new Uint8Array(await readFile(new URL(`icons/${file}`, BROWSER)));
    const [stem = file, extension = ""] = file.split(".");
    const path = name(bytes, stem, extension);
    icons[path] = { type, body: Buffer.from(bytes).toString("base64"), encoding: "base64" };
    return path;
  };
  const svgIcon = await icon("shore.svg", "image/svg+xml");
  const smallIcon = await icon("shore-192.png", "image/png");
  const largeIcon = await icon("shore-512.png", "image/png");
  const manifest = JSON.stringify({
    id: "/", name: "Shore", short_name: "Shore", start_url: "/", scope: "/", display: "standalone",
    background_color: APP_BACKGROUND, theme_color: APP_BACKGROUND,
    icons: [
      { src: svgIcon, type: "image/svg+xml", sizes: "any" },
      { src: smallIcon, type: "image/png", sizes: "192x192" },
      { src: largeIcon, type: "image/png", sizes: "512x512" },
    ],
  });
  const manifestPath = name(manifest, "manifest", "webmanifest");
  const worker = await bundle("service_worker.ts", false, { SHORE_PUSH_ICON: JSON.stringify(smallIcon) }, "iife");
  if (worker.chunks.length !== 0) throw new Error("Expected a self-contained service worker");
  const css = `${faces.join("\n")}\n${await browserStyles()}`;
  const jsPath = name(javascript, "app", "js");
  const bootPath = name(boot, "theme", "js");
  const cssPath = name(css, "app", "css");
  const install = `<link rel="manifest" href="${manifestPath}"><link rel="icon" href="${svgIcon}" type="image/svg+xml"><link rel="apple-touch-icon" href="${smallIcon}">`;
  const html = `<!doctype html><html lang="en" data-theme="default"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="dark"><meta name="theme-color" content="${APP_BACKGROUND}"><title>Shore</title>${install}<script src="${bootPath}"></script><link rel="stylesheet" href="${cssPath}"><script type="module" src="${jsPath}"></script></head><body><div id="root"></div><noscript>Enable JavaScript to use Shore.</noscript></body></html>`;
  const assets: Record<string, Asset> = {
    "/": { type: "text/html; charset=utf-8", body: html },
    [jsPath]: { type: "text/javascript; charset=utf-8", body: javascript },
    [bootPath]: { type: "text/javascript; charset=utf-8", body: boot },
    [cssPath]: { type: "text/css; charset=utf-8", body: css },
    ...Object.fromEntries(app.chunks.map((chunk) => [`/assets/${chunk.file}`, { type: "text/javascript; charset=utf-8", body: chunk.body }])),
    ...fonts,
    ...icons,
    [manifestPath]: { type: "application/manifest+json", body: manifest },
    "/sw.js": { type: "text/javascript; charset=utf-8", body: worker.script },
    ...await buildUi(`${install}<script src="${bootPath}"></script>`, uiCacheFile),
  };
  withCompressedCopies(assets, cacheFile);
  return "// Generated by scripts/build_browser.ts. Do not edit.\nexport const browserAssets: Readonly<Record<string, { type: string; body: string; encoding?: \"base64\"; br?: string; gzip?: string }>> = " + JSON.stringify(assets) + ";\n";
}

