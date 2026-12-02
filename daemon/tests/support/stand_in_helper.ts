import { spawn } from "node:child_process";
import { closeSync, writeSync } from "node:fs";
import { createInterface } from "node:readline";

interface Request {
  id?: number;
  op?: string;
  args?: { lines?: string[]; code?: number; error?: unknown };
  cancel?: number;
}

const received: Request[] = [];
const held = new Set<number>();

function send(reply: unknown): void {
  writeSync(1, `${JSON.stringify(reply)}\n`);
}

function complain(lines: readonly string[] = []): void {
  for (const line of lines) writeSync(2, `${line}\n`);
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY })) {
  const request = JSON.parse(line) as Request;
  received.push(request);
  if (request.cancel !== undefined) {
    if (held.delete(request.cancel)) send({ id: request.cancel, error: { name: "Error", message: "stopped as asked" } });
    continue;
  }
  const { id, op, args } = request;
  if (op === "echo") send({ id, result: { request, pid: process.pid } });
  else if (op === "received") send({ id, result: received });
  else if (op === "fail") send({ id, error: args?.error });
  else if (op === "hold") held.add(id ?? 0);
  else if (op === "noise") {
    writeSync(1, `\n   \nnot a reply\n${JSON.stringify({ id: 0, result: "for nobody" })}\n`);
    send({ id, result: "heard" });
  } else if (op === "exit") {
    complain(args?.lines);
    process.exit(args?.code ?? 0);
  } else if (op === "grandchild") {
    const child = spawn("sleep", ["30"], { stdio: "ignore" });
    child.unref();
    send({ id, result: child.pid });
  } else if (op === "vanish") {
    process.stdin.destroy();
    for (const fd of [0, 1, 2]) closeSync(fd);
    setTimeout(() => {}, 10_000);
    break;
  }
}
