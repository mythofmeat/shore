import { afterEach, expect, test } from "bun:test";

import { AGY_HOOK_COMMAND } from "../src/llm/providers/agy_hooks.ts";
import { shore } from "./support/cli.ts";

const servers: { stop: (closeActiveConnections?: boolean) => Promise<void> }[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop(true)));
});

function daemon(answer: () => Response): { url: string; got: unknown[] } {
  const got: unknown[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      got.push([request.method, new URL(request.url).pathname, request.headers.get("content-type"), await request.text()]);
      return answer();
    },
  });
  servers.push(server);
  return { url: `http://127.0.0.1:${String(server.port)}/token/hook`, got };
}

test("shore agy-hook posts what agy wrote to its input to the daemon as JSON, and prints the daemon's answer exactly as it came", async () => {
  const question = '{"hookEventName":"PreToolUse","toolCall":{"id":"call_1","name":"run_command"}}';
  const answering = daemon(() => new Response('{"decision":"allow"}'));
  expect(AGY_HOOK_COMMAND).toBe("agy-hook");
  expect(await shore([AGY_HOOK_COMMAND, answering.url], {}, { input: question })).toEqual({ code: 0, stdout: '{"decision":"allow"}', stderr: "" });
  expect(answering.got).toEqual([["POST", "/token/hook", "application/json", question]]);
});

test("a daemon that refuses a hook's question and one that can't be reached each fail the command and say which, and no answer is printed", async () => {
  const refusing = daemon(() => new Response("not here", { status: 404 }));
  expect(await shore([AGY_HOOK_COMMAND, refusing.url], {}, { input: "{}" })).toEqual({ code: 1, stdout: "", stderr: "error: shore refused the question (404)\n" });
  const gone = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null) });
  const port = gone.port;
  await gone.stop(true);
  const unreachable = await shore([AGY_HOOK_COMMAND, `http://127.0.0.1:${String(port)}/token/hook`], {}, { input: "{}" });
  expect([unreachable.code, unreachable.stdout]).toEqual([1, ""]);
  expect(unreachable.stderr).toStartWith("error: could not reach Shore: ");
  expect(unreachable.stderr.slice("error: ".length)).not.toContain("Error");
});

test("shore agy-hook is no part of the help, and says what it is for when asked", async () => {
  const top = await shore(["--help"], {});
  expect(top.stdout).not.toContain(AGY_HOOK_COMMAND);
  const own = await shore([AGY_HOOK_COMMAND, "--help"], {});
  expect(own.code).toBe(0);
  expect(own.stdout).toContain("Pass a question from one of agy's hooks to the daemon");
  expect(own.stdout).toContain("URL");
});
