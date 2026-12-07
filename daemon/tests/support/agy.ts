import type { AcpExit, AcpWire } from "../../src/llm/acp/types.ts";
import type { AgyServe, AgyToolHandler } from "../../src/llm/providers/agy_mcp.ts";
import type { AgyLocator } from "../../src/llm/providers/agy_connection.ts";
import type { AgyRun } from "../../src/llm/providers/agy_profile.ts";

export const noAgyRuns: AgyRun = () => Promise.resolve();

export const agyOnPath: AgyLocator = { installed: () => Promise.resolve("agy"), executable: () => Promise.resolve("agy"), updated: () => Promise.resolve(undefined) };

export interface FakeLogin {
  wire: AcpWire;
  wrote: string[];
  kills: number;
  say: (...lines: string[]) => void;
  exit: (code: number, stderr?: string) => void;
}

export function fakeLogin(): FakeLogin {
  const queue: string[] = [];
  let wake = (): void => {};
  let over = false;
  let leave = (_exit: AcpExit): void => {};
  const exited = new Promise<AcpExit>((resolve) => {
    leave = resolve;
  });
  async function* lines(): AsyncGenerator<string> {
    for (;;) {
      for (let line = queue.shift(); line !== undefined; line = queue.shift()) yield line;
      if (over) return;
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
  }
  const login: FakeLogin = {
    wrote: [],
    kills: 0,
    say: (...said) => {
      queue.push(...said);
      wake();
    },
    exit: (code, stderr = "") => {
      over = true;
      leave({ code, stderr });
      wake();
    },
    wire: {
      write: (line) => {
        login.wrote.push(line);
      },
      lines: lines(),
      exited,
      kill: () => {
        login.kills += 1;
        login.exit(143);
      },
    },
  };
  return login;
}

export const noAgyServe: AgyServe = () => ({ url: "http://127.0.0.1:9", close: () => {} });

export interface FakeToolServer {
  serve: AgyServe;
  handlers: AgyToolHandler[];
  closed: () => number;
  ask: (url: string, method: string, params?: unknown) => Promise<unknown>;
}

export function fakeToolServer(base = "http://127.0.0.1:9"): FakeToolServer {
  const handlers: AgyToolHandler[] = [];
  let closed = 0;
  return {
    handlers,
    closed: () => closed,
    serve: (handler) => {
      handlers.push(handler);
      return {
        url: base,
        close: () => {
          closed += 1;
        },
      };
    },
    ask: async (url, method, params) => {
      const handler = handlers.at(-1);
      if (handler === undefined) throw new Error("nothing is served yet");
      const response = await handler(new Request(url, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params === undefined ? {} : { params }) }) }));
      return await response.json();
    },
  };
}
