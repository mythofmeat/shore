import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import type { InlineConfig, Rolldown } from "vite";
import { WEB_CONTRACT, WEB_PROTOCOL } from "../src/web/contract.ts";
import { UI_PATH } from "../src/web/pages.ts";

const DAEMON = join(import.meta.dir, "..");
const ROOT = join(DAEMON, "src", "ui");

const TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".woff2": "font/woff2",
};

export interface UiAsset { type: string; body: string; encoding?: "base64" }

export const uiConfig: InlineConfig = {
  configFile: false,
  root: ROOT,
  base: "/",
  logLevel: "warn",
  define: { SHORE_WEB_CONTRACT: JSON.stringify(WEB_CONTRACT), SHORE_WEB_PROTOCOL: String(WEB_PROTOCOL) },
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": ROOT } },
  build: { write: false, assetsInlineLimit: 0, modulePreload: { polyfill: false }, chunkSizeWarningLimit: 2048, rolldownOptions: { output: { assetFileNames: "assets/ui-[name]-[hash][extname]", chunkFileNames: "assets/ui-[name]-[hash].js", entryFileNames: "assets/ui-[name]-[hash].js" } } },
};

function inputs(): string {
  const hash = createHash("sha256").update(readFileSync(import.meta.path)).update(readFileSync(join(DAEMON, "bun.lock")));
  const files = [...new Bun.Glob("src/**/*.{ts,tsx,js,css,html,json}").scanSync(DAEMON)].filter((file) => !file.endsWith("assets.generated.ts")).sort();
  for (const file of files) hash.update(file).update("\0").update(readFileSync(join(DAEMON, file))).update("\0");
  return hash.digest("hex");
}

function asset(file: Rolldown.OutputChunk | Rolldown.OutputAsset): UiAsset {
  const type = TYPES[extname(file.fileName)];
  if (type === undefined) throw new Error(`No content type for ${file.fileName}`);
  if (file.type === "chunk") return { type, body: file.code };
  return typeof file.source === "string" ? { type, body: file.source } : { type, body: Buffer.from(file.source).toString("base64"), encoding: "base64" };
}

async function bundle(): Promise<Record<string, UiAsset>> {
  const { build } = await import("vite");
  const built = await build(uiConfig);
  if (Array.isArray(built) || !("output" in built)) throw new Error("Expected one build of the interface");
  return Object.fromEntries(built.output.map((file) => [file.fileName === "index.html" ? UI_PATH : `/${file.fileName}`, asset(file)]));
}

export async function buildUi(head: string, cacheFile?: string): Promise<Record<string, UiAsset>> {
  const digest = inputs();
  const cached = cacheFile !== undefined && existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, "utf8")) as { digest: string; assets: Record<string, UiAsset> } : undefined;
  const assets = cached?.digest === digest ? cached.assets : await bundle();
  if (cacheFile !== undefined && cached?.digest !== digest) writeFileSync(cacheFile, JSON.stringify({ digest, assets }));
  const page = assets[UI_PATH];
  if (page === undefined) throw new Error("The interface was built without its page");
  return { ...assets, [UI_PATH]: { ...page, body: page.body.replace("<title>", `${head}<title>`) } };
}
