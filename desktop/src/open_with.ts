import { execFile, spawn } from "node:child_process";
import { basename } from "node:path";

export type Read = (command: string, args: string[]) => Promise<string>;
export interface Choice { app: string; token: string }

const MARKDOWN = "text/markdown";
const PORTAL = "org.freedesktop.impl.portal";
const OBJECT = "/org/freedesktop/portal/desktop";
const A_DAY = "86400";

export const read: Read = (command, args) => new Promise((resolve, reject) => {
  execFile(command, args, (error, stdout) => { if (error === null) resolve(stdout); else reject(error); });
});

export function launch({ app, token }: Choice, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("gtk-launch", [app, path], { env: { ...process.env, XDG_ACTIVATION_TOKEN: token }, stdio: ["ignore", "ignore", "inherit"] });
    child.once("error", reject);
    child.once("exit", (code) => { if (code === 0) resolve(); else reject(new Error(`gtk-launch ${app} exited with ${String(code)}`)); });
  });
}

function textApps(listing: string): { usual: string | undefined; all: string[] } {
  const [first = "", ...rest] = listing.split("\n");
  const id = (line: string) => /(\S+)\.desktop$/.exec(line)?.[1];
  return { usual: id(first), all: [...new Set(rest.flatMap((line) => id(line) ?? []))] };
}

const quoted = (text: string) => `'${text.replace(/[\\']/g, "\\$&")}'`;

export async function chooseApp(path: string, desktops: string, run: Read): Promise<Choice | null | undefined> {
  const { usual, all } = textApps(await run("gio", ["mime", MARKDOWN]).catch(() => ""));
  const options = { content_type: MARKDOWN, filename: basename(path), ...(usual === undefined ? {} : { last_choice: usual }) };
  const question = [
    `${OBJECT}/request/shore/${String(Date.now())}`, "", "",
    `@as [${all.map(quoted).join(", ")}]`,
    `{${Object.entries(options).map(([name, value]) => `${quoted(name)}: <${quoted(value)}>`).join(", ")}}`,
  ];
  for (const desktop of new Set([...desktops.toLowerCase().split(":").filter((name) => name !== ""), "gtk"])) {
    const answer = await run("gdbus", [
      "call", "--session", "--timeout", A_DAY, "--dest", `${PORTAL}.desktop.${desktop}`, "--object-path", OBJECT,
      "--method", `${PORTAL}.AppChooser.ChooseApplication`, ...question,
    ]).catch(() => undefined);
    if (answer === undefined) continue;
    if (!answer.startsWith("(uint32 0,")) return null;
    const said = (name: string) => new RegExp(`'${name}': <'([^']+)'>`).exec(answer)?.[1];
    const app = said("choice") ?? usual;
    return app === undefined ? undefined : { app, token: said("activation_token") ?? "" };
  }
  return undefined;
}
