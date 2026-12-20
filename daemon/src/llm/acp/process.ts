import type { AcpCommand, AcpWire } from "./types.ts";

export const STDERR_TAIL_CHARS = 2000;

async function* decoded(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  for await (const chunk of chunks) yield decoder.decode(chunk, { stream: true });
}

export async function* linesOf(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  let rest = "";
  for await (const text of decoded(chunks)) {
    const parts = (rest + text).split("\n");
    rest = parts.pop() ?? "";
    yield* parts;
  }
}

async function tailOf(chunks: AsyncIterable<Uint8Array>): Promise<string> {
  let tail = "";
  for await (const text of decoded(chunks)) tail = (tail + text).slice(-STDERR_TAIL_CHARS);
  return tail;
}

export function spawnAcp(spec: AcpCommand): AcpWire {
  const child = Bun.spawn(spec.command, { cwd: spec.cwd, env: spec.env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  const stderr = tailOf(child.stderr);
  return {
    write: (line) => {
      void child.stdin.write(`${line}\n`);
    },
    lines: linesOf(child.stdout),
    exited: child.exited.then(async (code) => ({ code, stderr: await stderr })),
    kill: (signal) => {
      child.kill(signal);
    },
  };
}
