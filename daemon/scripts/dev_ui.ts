import { createServer, type Plugin } from "vite";
import { UI_PATH } from "../src/web/pages.ts";
import { uiConfig } from "./build_ui.ts";

const [daemon = "http://127.0.0.1:7340", port = "7350"] = Bun.argv.slice(2);

const requireAsImport: Plugin = {
  name: "shore:require-as-import",
  transform(code, id) {
    if (!id.endsWith("validators.generated.js")) return undefined;
    const imports: string[] = [];
    const body = code.replaceAll(/require\(("[^"]+")\)/g, (_, file: string) => {
      const name = `required${String(imports.length)}`;
      imports.push(`import * as ${name} from ${file};`);
      return `(${name}.default?.__esModule ? ${name}.default : ${name})`;
    });
    return { code: `${imports.join("")}${body}`, map: null };
  },
};

const server = await createServer({
  ...uiConfig,
  plugins: [...uiConfig.plugins ?? [], requireAsImport],
  server: { host: "127.0.0.1", port: Number(port), strictPort: true, proxy: { "/api": { target: daemon, ws: true, changeOrigin: true, headers: { origin: daemon } } } },
});
await server.listen();
console.log(`http://127.0.0.1:${port}${UI_PATH} shows the interface as you edit it, connected to the daemon at ${daemon}`);
