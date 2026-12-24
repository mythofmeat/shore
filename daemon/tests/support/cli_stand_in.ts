import { CLIENT_VERSION } from "../../src/cli/skew.ts";
import type { Env } from "../../src/cli/terminal.ts";
import { cliHome, shore, signInFile, type Typing } from "./cli.ts";

export interface Call {
  readonly name: string;
  readonly body: Record<string, unknown>;
  readonly query: Readonly<Record<string, string>>;
}

export type Answer = (call: Call) => readonly unknown[];

export interface StandIn {
  readonly env: Record<string, string>;
  readonly calls: Call[];
  readonly opened: string[];
  readonly uploads: Uint8Array[];
  readonly attached: { readonly id: string; readonly text: string }[];
  run(argv: readonly string[], typing?: Typing, more?: Env): Promise<{ code: number; stdout: string; stderr: string }>;
  stop(): Promise<void>;
}

export interface Asked {
  readonly character?: string;
  readonly thread?: string;
}

export interface Serving {
  readonly character?: string | null;
  readonly thread?: string | null;
  readonly events?: readonly unknown[];
  readonly hello?: (asked: Asked) => { readonly character: string | null; readonly thread: string | null };
  readonly transfers?: Readonly<Record<string, string | Uint8Array>>;
  readonly upload?: Response;
  readonly attach?: (id: string, bytes: number) => Response | undefined;
}

export function output(call: Call, data: unknown): unknown[] {
  return [{ type: "command_output", name: call.name, data }];
}

export const ENDED = {
  type: "stream_end", content: "", finish_reason: "end_turn",
  metadata: { model: "opus", tokens: { input: 1, output: 2, cache_read: 0, cache_write: 0 }, timing: { total_ms: 0, ttft_ms: 0 } },
};

function ndjson(frames: readonly unknown[]): Response {
  return new Response(frames.map((frame) => `${JSON.stringify(frame)}\n`).join(""), { headers: { "content-type": "application/x-ndjson" } });
}

export function standIn(answer: Answer, serving: Serving = {}): StandIn {
  const calls: Call[] = [];
  const opened: string[] = [];
  const uploads: Uint8Array[] = [];
  const attached: { id: string; text: string }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      const query = Object.fromEntries(url.searchParams);
      if (url.pathname === "/api/hello") {
        const chosen = serving.hello?.(query) ?? { character: serving.character === undefined ? "ada" : serving.character, thread: serving.thread === undefined ? "main" : serving.thread };
        return Response.json({ server_name: "shore", server_version: CLIENT_VERSION, characters: [], selected_character: chosen.character, selected_thread: chosen.thread });
      }
      if (url.pathname === "/api/transfers" && request.method === "POST") {
        const content = new Uint8Array(await request.arrayBuffer());
        uploads.push(content);
        return serving.upload ?? Response.json({ transfer: "t-up", bytes: content.length });
      }
      const attachment = /^\/api\/attachments\/(.+)$/.exec(url.pathname)?.[1];
      if (attachment !== undefined && request.method === "PUT") {
        const content = await request.text();
        attached.push({ id: attachment, text: content });
        return serving.attach?.(attachment, content.length) ?? new Response(null, { status: 204 });
      }
      const transfer = /^\/api\/transfers\/(.+)$/.exec(url.pathname)?.[1];
      if (transfer !== undefined) {
        opened.push(`transfer ${transfer}`);
        const bytes = serving.transfers?.[transfer];
        return bytes === undefined ? new Response("gone", { status: 404 }) : new Response(bytes);
      }
      if (url.pathname === "/api/events") {
        opened.push(`events ${String(calls.length)}`);
        return ndjson(serving.events ?? []);
      }
      const name = url.pathname.replace(/^\/api\/op\//, "");
      const call: Call = { name, body: (await request.json()) as Record<string, unknown>, query };
      calls.push(call);
      return ndjson(answer(call));
    },
  });
  const origin = `http://127.0.0.1:${String(server.port)}`;
  const env = { ...cliHome(), SHORE_ADDR: origin };
  signInFile(env, origin, "tok");
  return {
    env, calls, opened, uploads, attached,
    run: (argv, typing = {}, more = {}) => shore(argv, { ...env, ...more }, typing),
    stop: async () => {
      await server.stop(true);
    },
  };
}
