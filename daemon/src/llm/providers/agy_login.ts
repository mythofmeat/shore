import type { AcpExit, AcpWire } from "../acp/types.ts";

export const AGY_LOGIN_FINISH_WITHIN_MS = 60_000;

export interface AgyLogin {
  url: string;
  submit: (code: string) => Promise<void>;
  close: () => void;
}

const LINK = /^https:\/\/\S+$/;

function wordsOf(said: readonly string[], exit: AcpExit): string {
  const lines = [...said, ...exit.stderr.split("\n").map((line) => line.trim())].filter((line) => line !== "");
  return lines.at(-1) ?? `exit code ${String(exit.code)}`;
}

export async function agyLogin(wire: AcpWire, linkWithinMs: number, finishWithinMs: number = AGY_LOGIN_FINISH_WITHIN_MS): Promise<AgyLogin> {
  const said: string[] = [];
  let found = (_url: string | undefined): void => {};
  const link = new Promise<string | undefined>((resolve) => {
    found = resolve;
  });
  const ended = (async () => {
    for await (const raw of wire.lines) {
      const line = raw.trim();
      if (line !== "") said.push(line);
      if (LINK.test(line)) found(line);
    }
    found(undefined);
  })();
  let silent = false;
  const waiting = setTimeout(() => {
    silent = true;
    wire.kill();
  }, linkWithinMs);
  const url = await link;
  clearTimeout(waiting);
  if (url === undefined) {
    if (silent) throw new Error(`\`agy acp --login\` printed no sign-in link within ${String(linkWithinMs / 1000)} seconds, so Shore stopped it`);
    throw new Error(`\`agy acp --login\` gave no sign-in link: ${wordsOf(said, await wire.exited)}`);
  }
  return {
    url,
    close: () => {
      wire.kill();
    },
    submit: async (code) => {
      const before = said.length;
      let slow = false;
      const finishing = setTimeout(() => {
        slow = true;
        wire.kill();
      }, finishWithinMs);
      wire.write(code);
      await ended;
      const exit = await wire.exited;
      clearTimeout(finishing);
      if (slow) throw new Error(`agy did not finish signing in within ${String(finishWithinMs / 1000)} seconds, so Shore stopped it`);
      if (exit.code !== 0) throw new Error(wordsOf(said.slice(before), exit));
    },
  };
}
