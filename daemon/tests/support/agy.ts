import type { AcpExit, AcpWire } from "../../src/llm/acp/types.ts";
import type { AgyRun } from "../../src/llm/providers/agy_profile.ts";

export const noAgyRuns: AgyRun = () => Promise.resolve();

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
