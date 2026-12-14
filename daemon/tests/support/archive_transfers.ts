import { writeFile } from "node:fs/promises";
import { parseOperationInput } from "../../src/operations/contracts.ts";
import { Server } from "../../src/swp/server.ts";
import { type RoutedMessage } from "../../src/swp/session.ts";
import { ArchiveTransferError, ArchiveTransfers, type ArchiveTransferLimits } from "../../src/web/archives.ts";
import { type WebSession } from "../../src/web/auth.ts";
import { type WebRecovery } from "../../src/web/recovery.ts";
import { until } from "./until.ts";

export type CommandRoute = Extract<RoutedMessage, { kind: "command" }>;

export function owner() {
  const controller = new AbortController();
  const session: WebSession = { id: crypto.randomUUID(), name: "Browser", createdAt: Date.now(), lastUsedAt: Date.now(), expiresAt: Date.now() + 60_000, signal: controller.signal };
  return { session, controller };
}

export function exportOutput(route: CommandRoute): string {
  const { output } = parseOperationInput("export_character", route.cmd.args);
  if (output === undefined) throw new Error("Browser exports name their archive file");
  return output;
}

export function upload(body: NonNullable<RequestInit["body"]> = "archive bytes", headers: Record<string, string> = {}, signal?: AbortSignal): Request {
  return new Request("http://localhost/api/archives", { method: "POST", body, headers: { "content-type": "application/octet-stream", "x-shore-filename": "ada.tar.gz", ...headers }, ...(signal === undefined ? {} : { signal }) });
}

export async function startWhenFree<T>(start: () => T): Promise<T> {
  const started: T[] = [];
  await until(() => {
    try {
      started.push(start());
      return true;
    } catch (error) {
      if (error instanceof ArchiveTransferError && error.message === "Another export or import is running; try again after it finishes") return false;
      throw error;
    }
  }, "the export or import under way to finish");
  const [first] = started;
  if (first === undefined) throw new Error("Nothing was started");
  return first;
}

export async function archiveFixture(cleanups: (() => Promise<unknown> | void)[], limits: Partial<ArchiveTransferLimits> = {}, singleCharacter = false, recovery?: WebRecovery) {
  const server = new Server({
    handshake: { hello: async () => ({ characters: singleCharacter ? [{ name: "ada" }] : [] }), history: async (selectedCharacter) => ({ messages: [], previousSegment: null, handover: null, config: {}, selectedCharacter, selectedThread: null, revision: 0 }), select: async (character) => ({ character, thread: null }) },
  });
  const commands: CommandRoute[] = [];
  let count = 0;
  const routing = (async () => { for await (const route of server.routes()) if (route.kind === "command") { commands.push(route); count += 1; } })();
  const transfers = new ArchiveTransfers(server, () => true, limits, recovery);
  cleanups.push(async () => { await transfers.close(); server.stop(); await routing; });
  const next = async () => { await until(() => commands.length > 0, "the archive transfer to settle"); const command = commands.shift(); if (command === undefined) throw new Error("Missing archive command"); return command; };
  const finish = async (route: CommandRoute, scenario = "completed", contents: Uint8Array = new TextEncoder().encode("download archive")) => {
    const name = route.cmd.name;
    let data: unknown;
    if (name === "export_character") {
      const output = exportOutput(route);
      await writeFile(output, contents);
      data = { character: parseOperationInput(name, route.cmd.args).character, archive: output, bytes: contents.length, live: true, call_diagnostics: "included", external_memory: "rebuild_from_archived_segments" };
    } else if (name === "import_character") {
      const args = parseOperationInput(name, route.cmd.args);
      data = { character: "ada", archive: args.archive, imported: true, external_memory: "queued_for_rebuild_when_retain_is_enabled" };
    } else throw new Error(`Unexpected command ${name}`);
    const rid = route.meta.rid;
    if (rid === null) throw new Error("Missing archive request ID");
    const send = (message: Parameters<typeof server.sessionRouter.sendToSession>[1]) => server.sessionRouter.sendToSession(route.meta.session.sessionId, message);
    await send({ type: "command_output", rid: "unrelated", name, data: {} });
    if (scenario !== "missing") await send({ type: "command_output", rid, name: scenario === "wrong-name" ? "status" : name, data: scenario === "invalid" ? {} : data });
    if (scenario === "duplicate") await send({ type: "command_output", rid, name, data });
    await send({ type: "request_finished", rid, outcome: scenario === "failed" ? "failed" : scenario === "cancelled" ? "cancelled" : "completed", ...(scenario === "failed" ? { error: { code: "invalid_request" as const, message: "Refusing to overwrite existing character" } } : {}) });
  };
  return { server, transfers, next, finish, count: () => count };
}
