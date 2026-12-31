import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extract } from "tar";
import { threadDataDir } from "../src/config/dirs.ts";
import { startDaemon, type RunningDaemon } from "../src/daemon/run.ts";
import type { SidecarProvider, SidecarRequest } from "../src/llm/types.ts";
import { conversationIn, readConversation } from "../src/storage/conversations.ts";
import { required } from "../src/util/required.ts";
import { DEVICES_FILE } from "../src/web/devices.ts";
import { PROMPT_LIST_TOML } from "./support/prompt_list.ts";
import { signedInCli, TEST_PASSWORD } from "./support/signed_in.ts";
import { until } from "./support/until.ts";

let TOKEN = "";
const running: RunningDaemon[] = [];
afterEach(async () => {
  for (const started of running.splice(0)) {
    started.stop();
    await started.done;
  }
});

function replying(text: string): SidecarProvider {
  return {
    async *stream(request: SidecarRequest) {
      yield { type: "start", model: request.model };
      yield { type: "text", text };
      yield {
        type: "done", content: text, finish_reason: "end_turn",
        usage: { input_tokens: 4, output_tokens: 2, cache_read_tokens: 0, cache_creation_tokens: 0 },
        timing: { total_ms: 1, time_to_first_token_ms: 1 },
      };
    },
    generate: () => { throw new Error("this test never calls generate"); },
  } as unknown as SidecarProvider;
}

interface Place { origin: string; dataDir: string }

async function daemon(provider?: SidecarProvider): Promise<Place> {
  const root = await mkdtemp(join(tmpdir(), "shore-http-api-"));
  const configDir = join(root, "config");
  for (const name of ["ada", "bo"]) {
    const workspace = join(configDir, "characters", name, "workspace");
    await mkdir(workspace, { recursive: true });
    await writeFile(join(workspace, "SOUL.md"), `# ${name}\n`);
  }
  const configPath = join(configDir, "shore.toml");
  await writeFile(configPath, `[chat]\nmodel = "anthropic:claude-opus-4-8"\nmax_retries = 0\n[providers.anthropic]\napi_key_env = "SHORE_TEST_KEY"\n${PROMPT_LIST_TOML}[daemon.web]\nenabled = true\nbind_addr = "127.0.0.1:0"\n`);
  const started = await startDaemon({
    argv: ["--config", configPath, "--addr", "127.0.0.1:0"],
    env: {
      XDG_CONFIG_HOME: join(root, "xdg-config"), XDG_DATA_HOME: join(root, "data"), XDG_CACHE_HOME: join(root, "cache"),
      XDG_RUNTIME_DIR: join(root, "runtime"), HOME: root, SHORE_TEST_KEY: "sk-test",
    },
    providers: provider === undefined ? {} : { anthropic: provider },
    instancesPath: join(root, "instances.json"), watchConfig: false, autoDiscovery: false,
  });
  running.push(started);
  const origin = required(started.web).origin;
  TOKEN = await signedInCli(origin);
  return { origin, dataDir: started.runtime.config.dirs.data };
}

function post(place: Place, path: string, credential: string | undefined, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${place.origin}${path}`, {
    method: "POST",
    headers: {
      ...(credential === undefined ? {} : { authorization: `Bearer ${credential}` }),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function automationKey(place: Place, operations: readonly string[], name = "Phone"): Promise<{ id: string; token: string }> {
  const answer = await post(place, "/api/devices/automation", TOKEN, { name, operations });
  expect(answer.status).toBe(200);
  const created = await answer.json() as { device: { id: string; kind: string; operations: string[] }; token: string };
  expect(created.device).toMatchObject({ kind: "automation", operations: [...operations].sort() });
  return { id: created.device.id, token: created.token };
}

async function lines(response: Response): Promise<Record<string, unknown>[]> {
  return (await response.text()).split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("running an operation over HTTP", () => {
  test("an automation key runs the operations it was given, with no Origin header, and nothing else", async () => {
    const place = await daemon();
    const key = await automationKey(place, ["halt"]);
    const other = await automationKey(place, ["halt"], "Tablet");

    const set = await post(place, "/api/op/halt", key.token, { on: true });
    expect(set.status).toBe(200);
    expect(((await set.json()) as { halted: boolean }).halted).toBe(true);

    for (const [path, body] of [["/api/op/status", {}], ["/api/devices/list", undefined], ["/api/login-code", undefined], ["/api/devices/automation", { name: "more", operations: ["status"] }], ["/api/devices/revoke", { id: other.id }]] as const) {
      const refused = await post(place, path, key.token, body);
      expect(refused.status).toBe(403);
      expect(((await refused.json()) as { code: string }).code).toBe("forbidden");
    }
    const socket = await fetch(`${place.origin}/api/swp`, { headers: { authorization: `Bearer ${key.token}` } });
    expect(socket.status).toBe(403);
    expect((await post(place, "/api/op/halt", other.token, {})).status, "the other device is still signed in").toBe(200);

    expect((await post(place, "/api/devices/revoke", TOKEN, { id: key.id })).status).toBe(204);
    const revoked = await post(place, "/api/op/halt", key.token, {});
    expect(revoked.status).toBe(401);
  });

  test("keys are kept on disk as digests, owner-only, and survive a restart of their store", async () => {
    const place = await daemon();
    const key = await automationKey(place, ["halt", "status"], "Home Assistant");
    const path = join(place.dataDir, DEVICES_FILE);
    const stored = await readFile(path, "utf8");
    expect(stored).not.toContain(key.token);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const listed = await (await post(place, "/api/devices/list", TOKEN)).json() as { devices: { id: string; name: string; kind: string; current: boolean }[] };
    expect(listed.devices.find((device) => device.id === key.id)).toMatchObject({ name: "Home Assistant", kind: "automation", current: false });
  });

  test("a key can't be made for nothing, for an operation that doesn't exist, or for one that only a connection can run", async () => {
    const place = await daemon();
    const refusals: [unknown, string][] = [
      [{ name: "Phone", operations: [] }, "Choose at least one operation the key may run"],
      [{ name: "Phone", operations: ["no_such_operation", "halt"] }, "A key can't run no_such_operation"],
      [{ name: "Phone", operations: ["switch_thread"] }, "A key can't run switch_thread"],
      [{ name: " ", operations: ["halt"] }, "Give the device a name of 1 to 64 characters, without control characters"],
      [{ name: "Phone" }, "Name the key and list the operations it may run"],
    ];
    for (const [body, message] of refusals) {
      const refused = await post(place, "/api/devices/automation", TOKEN, body);
      expect([refused.status, await refused.json()]).toEqual([400, { code: "invalid_request", message }]);
    }
  });

  test("signing a device out needs to say which, and an unknown one is not found", async () => {
    const place = await daemon();
    const answers = [
      [await post(place, "/api/devices/revoke", TOKEN, {}), 400, "Say which device to sign out"],
      [await post(place, "/api/devices/revoke", TOKEN, { id: "nobody" }), 404, "No device has that id"],
      [await post(place, "/api/devices/decide", TOKEN, { code: "AAAA", allow: true }), 404, "Unknown endpoint for a signed-in device"],
    ] as const;
    for (const [answer, status, message] of answers) expect([answer.status, await answer.json()]).toEqual([status, { code: answer.status === 404 ? "not_found" : "invalid_request", message }]);
  });

  test("the device list marks only the asker as this one, and leaves out when a device was used until it has been", async () => {
    const place = await daemon();
    const key = await automationKey(place, ["halt"]);
    const listed = async (credential: string) => (await (await post(place, "/api/devices/list", credential)).json() as { devices: Record<string, unknown>[] }).devices;
    const byCli = await listed(TOKEN);
    expect(byCli.map((device) => [device["kind"], device["name"], device["current"]])).toEqual([["cli", "Test CLI", true], ["automation", "Phone", false]]);
    expect(byCli[1]).toEqual({ id: key.id, kind: "automation", name: "Phone", created_at: byCli[1]?.["created_at"], operations: ["halt"], current: false });
    expect((await post(place, "/api/op/halt", key.token, {})).status).toBe(200);
    const after = (await listed(TOKEN))[1];
    expect([typeof after?.["last_used_at"], after?.["current"]]).toEqual(["number", false]);
    const signed = await post(place, "/api/login-code", TOKEN);
    const { code } = await signed.json() as { code: string };
    const login = await fetch(`${place.origin}/api/login`, { method: "POST", headers: { origin: place.origin, "content-type": "application/json" }, body: JSON.stringify({ code }) });
    const cookie = login.headers.get("set-cookie")?.split(";", 1)[0] ?? "";
    const browser = (await listed(TOKEN)).find((device) => device["kind"] === "browser");
    expect(browser?.["current"], "the CLI is not that browser").toBe(false);
    const own = await (await fetch(`${place.origin}/api/devices/list`, { method: "POST", headers: { origin: place.origin, cookie } })).json() as { devices: Record<string, unknown>[] };
    expect(own.devices.map((device) => [device["kind"], device["current"]])).toEqual([["browser", true], ["cli", false], ["automation", false]]);
  });

  test("hello takes a character or thread given empty as none given", async () => {
    const place = await daemon();
    const hello = async (query: string) => await (await fetch(`${place.origin}/api/hello${query}`, { headers: { authorization: `Bearer ${TOKEN}` } })).json() as Record<string, unknown>;
    const plain = await hello("");
    expect(await hello("?character=&thread=")).toEqual(plain);
    expect([plain["selected_character"], (await hello("?character=bo"))["selected_character"]]).toEqual([undefined, "bo"]);
  });

  test("hello without a character names the one that was used last, which is where such a request goes", async () => {
    const place = await daemon();
    const hello = async (query: string) => await (await fetch(`${place.origin}/api/hello${query}`, { headers: { authorization: `Bearer ${TOKEN}` } })).json() as Record<string, unknown>;
    expect((await post(place, "/api/op/create_thread?character=bo", TOKEN, { name: "garden" })).status).toBe(200);
    expect(await hello("")).toMatchObject({ selected_character: "bo", selected_thread: "main" });
    expect(await hello("?thread=garden")).toMatchObject({ selected_character: "bo", selected_thread: "garden" });
    expect((await hello("?character=zed"))["selected_character"]).toBeUndefined();
    const threads = await (await post(place, "/api/op/list_threads", TOKEN, {})).json() as { threads: { id: string }[] };
    expect(threads.threads.map((thread) => thread.id)).toContain("garden");
  });

  test("the sign-in code page is for POST, and a device asking anything else is told the endpoint is unknown", async () => {
    const place = await daemon();
    const asked = await fetch(`${place.origin}/api/login-code`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect([asked.status, await asked.json()]).toEqual([404, { code: "not_found", message: "Unknown endpoint for a signed-in device" }]);
  });

  test("a device holds at most four uploads at once", async () => {
    const place = await daemon();
    const upload = () => fetch(`${place.origin}/api/transfers`, { method: "POST", body: "x", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/octet-stream" } });
    for (let held = 0; held < 4; held += 1) expect((await upload()).status).toBe(200);
    const refused = await upload();
    expect([refused.status, await refused.json()]).toEqual([400, { code: "invalid_request", message: "Maximum of 4 active transfers per device; complete an existing transfer or wait 15 minutes." }]);
  });

  test("a command's answer is its result, and a failure is its code and message under the matching HTTP status", async () => {
    const place = await daemon();
    const listed = await post(place, "/api/op/list_characters", TOKEN, {});
    expect(listed.status).toBe(200);
    expect(JSON.stringify(await listed.json())).toContain("\"ada\"");

    const wrong = await post(place, "/api/op/thread_label?character=ada", TOKEN, { label: "missing its name" });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toMatchObject({ code: "invalid_request" });

    const missing = await post(place, "/api/op/thread_label?character=ada", TOKEN, { name: "nowhere", label: "x" });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: "not_found" });

    const unknown = await post(place, "/api/op/no_such_operation", TOKEN, {});
    expect(unknown.status).toBe(404);
    const connectionOnly = await post(place, "/api/op/switch_character", TOKEN, { name: "bo" });
    expect(connectionOnly.status).toBe(400);
    expect(((await connectionOnly.json()) as { message: string }).message).toContain("?character=");
    const notJson = await post(place, "/api/op/status", TOKEN, undefined, { "content-type": "text/plain", "content-length": "3" });
    expect(notJson.status).toBe(400);
    const credential = await post(place, "/api/op/status", "not-a-credential", {});
    expect(credential.status).toBe(401);
  });

  test("the character and thread come from the query string, so they never collide with an operation's own arguments", async () => {
    const place = await daemon();
    expect((await post(place, "/api/op/create_thread?character=bo", TOKEN, { name: "garden" })).status).toBe(200);
    const bo = await (await post(place, "/api/op/list_threads?character=bo", TOKEN, {})).json() as { threads: { id: string }[] };
    expect(bo.threads.map((thread) => thread.id)).toContain("garden");
    const ada = await (await post(place, "/api/op/list_threads?character=ada", TOKEN, {})).json() as { threads: { id: string }[] };
    expect(ada.threads.map((thread) => thread.id)).not.toContain("garden");
  });

  test("a request for a character that doesn't exist is refused, whichever one was used last, unless it is about no character", async () => {
    const place = await daemon(replying("noted"));
    expect((await post(place, "/api/op/message?character=ada", TOKEN, { text: "for ada", stream: false })).status).toBe(200);
    const asked: [string, unknown][] = [
      ["message", { text: "for zed", stream: false }], ["delete", { refs: ["last"] }], ["create_thread", { name: "garden" }],
      ["switch_model", { name: "anthropic:claude-haiku-4-5" }], ["list_models", {}], ["config", {}],
    ];
    for (const [name, args] of asked) {
      const refused = await post(place, `/api/op/${name}?character=zed`, TOKEN, args);
      expect([name, refused.status, await refused.json()]).toEqual([name, 400, { code: "invalid_request", message: 'character "zed" not found (available: ["ada", "bo"])' }]);
    }
    expect((await post(place, "/api/op/list_characters?character=zed", TOKEN, {})).status).toBe(200);
    const kept = await (await post(place, "/api/op/log?character=ada", TOKEN, {})).json() as { messages: { content: string }[] };
    expect(kept.messages.map((message) => message.content)).toEqual(["for ada", "noted"]);
    const nobody = await post(place, "/api/op/list_threads", TOKEN, {});
    expect(nobody.status, "a request that names none goes to the one used last").toBe(200);
  });

  test("a request talks in the thread it names, and a thread that doesn't exist means the most recently active one", async () => {
    const place = await daemon(replying("noted"));
    const undecided = await post(place, "/api/op/list_threads", TOKEN, {});
    expect(undecided.status).toBe(400);
    expect(((await undecided.json()) as { message: string }).message).toContain("multiple characters");
    expect((await post(place, "/api/op/create_thread?character=ada", TOKEN, { name: "garden" })).status).toBe(200);
    expect((await post(place, "/api/op/message?character=ada&thread=garden", TOKEN, { text: "in the garden", stream: false })).status).toBe(200);
    expect((await post(place, "/api/op/message?character=ada&thread=nowhere", TOKEN, { text: "still there", stream: false })).status).toBe(200);
    const contents = async (query: string) => ((await (await post(place, `/api/op/log?${query}`, TOKEN, {})).json()) as { messages: { content: string }[] }).messages.map((message) => message.content);
    expect(await contents("character=ada&thread=garden")).toEqual(["in the garden", "noted", "still there", "noted"]);
    expect(await contents("character=ada")).toEqual(["in the garden", "noted", "still there", "noted"]);
    expect(await contents("character=ada&thread=main")).toEqual([]);
  });

  test("a message streams its frames one JSON object per line when asked, and otherwise answers how it finished", async () => {
    const place = await daemon(replying("hello there"));
    const streamed = await post(place, "/api/op/message?character=ada", TOKEN, { text: "hi", stream: true }, { accept: "application/x-ndjson" });
    expect(streamed.headers.get("content-type")).toBe("application/x-ndjson");
    const frames = await lines(streamed);
    const types = frames.map((frame) => frame["type"]);
    expect(types).toContain("stream_start");
    expect(types.at(-1)).toBe("request_finished");
    expect(frames.at(-1)).toMatchObject({ outcome: "completed" });
    expect(frames.filter((frame) => frame["type"] === "stream_chunk").map((frame) => frame["text"]).join("")).toBe("hello there");
    expect(new Set(frames.map((frame) => frame["rid"]))).toEqual(new Set([streamed.headers.get("shore-request")]));

    const answered = await post(place, "/api/op/message?character=ada", TOKEN, { text: "again", stream: false });
    expect(await answered.json()).toMatchObject({ type: "request_finished", outcome: "completed", rid: answered.headers.get("shore-request") });

    const log = await (await post(place, "/api/op/log?character=ada", TOKEN, { count: 10 })).json() as { messages: { content: string }[] };
    expect(log.messages.map((message) => message.content)).toEqual(["hi", "hello there", "again", "hello there"]);
  });

  test("a reply that fails ends the request with the failure's code, message and HTTP status", async () => {
    const failing = { async *stream() { yield* []; throw new Error("the model fell over"); }, generate: () => { throw new Error("unused"); } } as unknown as SidecarProvider;
    const place = await daemon(failing);
    const failed = await post(place, "/api/op/message?character=ada", TOKEN, { text: "hi", stream: false });
    expect(failed.status).toBe(500);
    const problem = await failed.json() as { code: string; message: string };
    expect(problem.code).toBe("internal_error");
    expect(problem.message).toContain("the model fell over");
    const streamed = await lines(await post(place, "/api/op/message?character=ada", TOKEN, { text: "hi", stream: true }, { accept: "application/x-ndjson" }));
    expect(streamed.map((frame) => frame["type"]).slice(-2)).toEqual(["error", "request_finished"]);
    expect(streamed.at(-1)).toMatchObject({ outcome: "failed" });
  });

  test("stopping work answers at once", async () => {
    const place = await daemon();
    const stopped = await post(place, "/api/op/cancel?character=ada", TOKEN);
    expect([stopped.status, stopped.headers.get("shore-request")]).toEqual([200, null]);
    expect(await stopped.json()).toBeNull();
  });
});

describe("files sent apart from their message", () => {
  const put = (place: Place, id: string, credential: string, body: Uint8Array | string) => fetch(`${place.origin}/api/attachments/${id}`, { method: "PUT", body, headers: { authorization: `Bearer ${credential}` } });
  const message = (upload: string, filename = "film.mkv") => ({ text: "look", stream: false, image_data: [{ filename, upload }] });

  test("a file too big for a message goes with it all the same, whichever of the two is sent first, and an empty one does too", async () => {
    const place = await daemon(replying("nice"));
    const film = new Uint8Array(33 * 1024 * 1024).map((_, at) => at % 251);
    const [first, second, empty] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const uploaded = await put(place, first, TOKEN, film);
    expect([uploaded.status, await uploaded.text()]).toEqual([204, ""]);
    expect(await (await post(place, "/api/op/message?character=ada", TOKEN, message(first))).json()).toMatchObject({ outcome: "completed" });

    const waiting = post(place, "/api/op/message?character=ada", TOKEN, message(second));
    expect((await put(place, second, TOKEN, film)).status).toBe(204);
    expect(await (await waiting).json()).toMatchObject({ outcome: "completed" });

    expect((await put(place, empty, TOKEN, "")).status).toBe(204);
    expect(await (await post(place, "/api/op/message?character=ada", TOKEN, message(empty, "empty.txt"))).json()).toMatchObject({ outcome: "completed" });

    const log = await (await post(place, "/api/op/log?character=ada", TOKEN, { count: 10 })).json() as { messages: { role: string; images: { name: string; path: string }[] }[] };
    const sent = log.messages.filter(({ role }) => role === "user").map(({ images }) => required(images[0]));
    expect(sent.map(({ name, path }) => [name, statSync(path).size])).toEqual([["film.mkv", film.length], ["film.mkv", film.length], ["empty.txt", 0]]);
  });

  test("a message whose file never made it fails with the reason, and an id is good for one upload", async () => {
    const place = await daemon(replying("unused"));
    const id = crypto.randomUUID();
    expect((await put(place, id, TOKEN, "words")).status).toBe(204);
    const again = await put(place, id, TOKEN, "others");
    expect([again.status, await again.json()]).toEqual([400, { code: "invalid_request", message: "already uploaded" }]);

    const cut = crypto.randomUUID();
    const waiting = post(place, "/api/op/message?character=ada", TOKEN, message(cut));
    const leaving = new AbortController();
    const upload = fetch(`${place.origin}/api/attachments/${cut}`, {
      method: "PUT", headers: { authorization: `Bearer ${TOKEN}` }, signal: leaving.signal,
      body: new ReadableStream<Uint8Array>({ start: (controller) => { controller.enqueue(new Uint8Array(100_000)); } }),
    }).catch(() => undefined);
    await Bun.sleep(100);
    leaving.abort();
    await upload;
    const failed = await waiting;
    expect([failed.status, await failed.json()]).toEqual([400, { code: "invalid_request", message: "Upload of film.mkv failed: connection lost" }]);
  });

  test("a key that may send messages may send their files, another may not, and only an id's own address takes one", async () => {
    const place = await daemon();
    const speaker = await automationKey(place, ["message"], "Speaker");
    const reader = await automationKey(place, ["status"], "Reader");
    const id = crypto.randomUUID();
    expect((await put(place, id, reader.token, "words")).status).toBe(403);
    expect((await put(place, id, speaker.token, "words")).status).toBe(204);
    expect((await put(place, id, "not-a-credential", "words")).status).toBe(401);
    for (const elsewhere of ["", "photo.png", `${id}/more`, id.slice(1)]) expect((await put(place, elsewhere, TOKEN, "words")).status).toBe(404);
    expect((await fetch(`${place.origin}/api/attachments/${id}`, { headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(404);
  });
});

describe("what else a signed-in device can do", () => {
  test("an archive comes down from an export and goes back up for an import, and only to the device that made it", async () => {
    const place = await daemon();
    const exported = await (await post(place, "/api/op/export_character", TOKEN, { character: "ada" })).json() as { transfer: string; bytes: number };
    const download = (credential: string) => fetch(`${place.origin}/api/transfers/${exported.transfer}`, { headers: { authorization: `Bearer ${credential}` } });
    const key = await automationKey(place, ["halt"]);
    expect((await download(key.token)).status).toBe(403);
    const got = await download(TOKEN);
    expect([got.status, got.headers.get("content-type")]).toEqual([200, "application/x-tar"]);
    const archive = new Uint8Array(await got.arrayBuffer());
    expect(archive.length).toBe(exported.bytes);
    expect((await download(TOKEN)).status).toBe(404);

    const upload = (body: Uint8Array, type = "application/octet-stream") => fetch(`${place.origin}/api/transfers`, { method: "POST", body, headers: { authorization: `Bearer ${TOKEN}`, "content-type": type } });
    expect((await upload(archive, "application/json")).status).toBe(400);
    expect((await upload(new Uint8Array())).status).toBe(400);
    const sent = await upload(archive);
    const { transfer, bytes } = await sent.json() as { transfer: string; bytes: number };
    expect(bytes).toBe(archive.length);
    const refused = await post(place, "/api/op/import_archive", TOKEN, { transfer });
    expect(await refused.json()).toEqual({ code: "invalid_request", message: "Refusing to overwrite existing character 'ada'" });
    expect((await post(place, "/api/op/delete_character", TOKEN, { character: "ada", confirm: "ada" })).status).toBe(200);
    const again = await (await upload(archive)).json() as { transfer: string };
    const imported = await post(place, "/api/op/import_archive", TOKEN, { transfer: again.transfer });
    expect(await imported.json()).toMatchObject({ characters: ["ada"] });
  });

  test("a backup has every character, and is made once the reply being written is finished, which is in it, while a message sent meanwhile is answered after it", async () => {
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const asked: (string | undefined)[] = [];
    const answers = replying("The roof is dry.");
    const place = await daemon({ ...answers, async *stream(request: SidecarRequest) {
      asked.push(request.context?.character);
      if (asked.length === 1) await held;
      yield* answers.stream(request);
    } });
    const say = async (character: string, text: string) => await (await post(place, `/api/op/message?character=${character}`, TOKEN, { text, stream: false })).json();
    try {
      const first = say("ada", "How is the roof?");
      await until(() => asked.length === 1, "the reply being written");
      const reading = spyOn(required(running.at(-1)).runtime.snapshotGate, "withSnapshot");
      let made: { characters: string[]; transfer: string } | undefined;
      void post(place, "/api/op/export_backup", TOKEN, {}).then(async (answer) => { made = await answer.json() as typeof made; });
      await until(() => reading.mock.calls.length === 1, "the backup asking to read the data");
      const second = say("bo", "How is the garden?");
      await Bun.sleep(200);
      expect([made, asked]).toEqual([undefined, ["ada"]]);
      release();
      await until(() => made !== undefined, "the backup being made once the reply was finished");
      expect(made?.characters).toEqual(["ada", "bo"]);
      const unpacked = await mkdtemp(join(tmpdir(), "shore-http-backup-"));
      const archive = join(unpacked, "backup.tar");
      await writeFile(archive, await (await fetch(`${place.origin}/api/transfers/${String(made?.transfer)}`, { headers: { authorization: `Bearer ${TOKEN}` } })).bytes());
      await extract({ file: archive, cwd: unpacked });
      const saved = (character: string) => readConversation(conversationIn(threadDataDir(join(unpacked, "data"), character, "main"))) ?? "";
      expect([saved("ada").includes("The roof is dry."), saved("bo").includes("How is the garden?")]).toEqual([true, false]);
      for (const reply of [first, second]) expect(await reply).toMatchObject({ outcome: "completed" });
      expect(asked).toEqual(["ada", "bo"]);
    } finally {
      release();
    }
  });

  test("a device can follow a character's events as they happen, one JSON object per line", async () => {
    const place = await daemon(replying("heard you"));
    const events = await fetch(`${place.origin}/api/events?character=ada`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(events.headers.get("content-type")).toBe("application/x-ndjson");
    const reader = required(events.body).pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    const heard = () => text.split("\n").slice(0, -1).map((line) => JSON.parse(line) as Record<string, unknown>);
    const replied = () => heard().some((frame) => frame["type"] === "new_message" && frame["role"] === "assistant" && frame["content"] === "heard you");
    expect((await post(place, "/api/op/message?character=ada", TOKEN, { text: "hello", stream: true })).status).toBe(200);
    while (!replied()) {
      const next = await reader.read();
      if (next.done) throw new Error(`the events ended first: ${text}`);
      text += next.value;
    }
    expect(heard()[0]).toEqual({ type: "ping" });
    await reader.cancel();
    const key = await automationKey(place, ["halt"]);
    for (const path of ["/api/events", "/api/hello"]) expect((await fetch(`${place.origin}${path}`, { headers: { authorization: `Bearer ${key.token}` } })).status).toBe(403);
    expect((await fetch(`${place.origin}/api/transfers`, { method: "POST", body: "x", headers: { authorization: `Bearer ${key.token}`, "content-type": "application/octet-stream" } })).status).toBe(403);
  });

  test("a request still running when the daemon stops ends with an error saying so", async () => {
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const holding = {
      async *stream(request: SidecarRequest) { yield { type: "start", model: request.model }; yield { type: "text", text: "partial" }; await held; },
      generate: () => { throw new Error("unused"); },
    } as unknown as SidecarProvider;
    const place = await daemon(holding);
    const answer = await post(place, "/api/op/message?character=ada", TOKEN, { text: "hi", stream: true }, { accept: "application/x-ndjson" });
    const reader = required(answer.body).pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    while (!text.includes("partial")) text += (await reader.read()).value ?? "";
    const stopping = running.at(-1);
    stopping?.stop();
    for (let next = await reader.read(); !next.done; next = await reader.read()) text += next.value;
    release();
    const last = JSON.parse(text.trim().split("\n").at(-1) ?? "{}") as { type: string; message: string };
    expect(last).toMatchObject({ type: "error", message: "The daemon stopped before the request finished" });
  });
});

describe("a browser's own requests", () => {
  test("a signed-in browser can run an operation from its page, and nothing without a page can use its cookie", async () => {
    const place = await daemon();
    const code = await (await post(place, "/api/login-code", TOKEN)).json() as { code: string };
    const login = await fetch(`${place.origin}/api/login`, {
      method: "POST", headers: { origin: place.origin, "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0" },
      body: JSON.stringify({ code: code.code }),
    });
    expect(login.status).toBe(200);
    const cookie = required(login.headers.get("set-cookie")).split(";")[0] ?? "";
    const fromPage = await post(place, "/api/op/list_characters", undefined, {}, { origin: place.origin, cookie });
    expect(fromPage.status).toBe(200);
    const withoutPage = await post(place, "/api/op/list_characters", undefined, {}, { cookie });
    expect(withoutPage.status).toBe(403);

    const listed = await (await post(place, "/api/devices/list", undefined, undefined, { origin: place.origin, cookie })).json() as { devices: { kind: string; name: string; current: boolean; id: string }[] };
    const browser = required(listed.devices.find((device) => device.kind === "browser"));
    expect(browser).toMatchObject({ name: "Firefox on Linux", current: true });
    expect((await post(place, "/api/devices/revoke", TOKEN, { id: browser.id })).status).toBe(204);
    expect((await post(place, "/api/op/list_characters", undefined, {}, { origin: place.origin, cookie })).status).toBe(401);
  });
});

describe("signing in a CLI with the password", () => {
  const start = async (place: Place, name = "desktop", password = TEST_PASSWORD): Promise<Response> => await post(place, "/api/sign-in", undefined, { name, password });

  test("gives the CLI a credential of its own, listed as this one when it asks", async () => {
    const place = await daemon();
    const granted = await start(place);
    expect(granted.status).toBe(200);
    const { token } = await granted.json() as { token: string };
    expect(token).not.toBe(TOKEN);
    expect((await post(place, "/api/op/status?character=ada", token, {})).status).toBe(200);
    const devices = await (await post(place, "/api/devices/list", token)).json() as { devices: { kind: string; name: string; current: boolean }[] };
    expect(devices.devices.map((device) => [device.kind, device.name, device.current])).toEqual([["cli", "Test CLI", false], ["cli", "desktop", true]]);
    expect(Object.keys(devices)).toEqual(["devices"]);
  });

  test("a sign-in the daemon can't record is answered as such, and the CLI may ask again", async () => {
    const place = await daemon();
    const renaming = spyOn(fs, "renameSync").mockImplementation(() => { throw new Error("the disk said no"); });
    let refused: Response;
    try { refused = await start(place); } finally { renaming.mockRestore(); }
    expect([refused.status, await refused.json()]).toEqual([503, { code: "unavailable", message: "The daemon couldn’t record this sign-in" }]);
    expect((await start(place)).status).toBe(200);
  });

  test("a body too big, another site's page, or the old approval endpoints get nowhere", async () => {
    const place = await daemon();
    const answers: [Response, number, string][] = [
      [await post(place, "/api/sign-in", undefined, { name: "x".repeat(70_000), password: TEST_PASSWORD }), 413, "Request body is too large"],
      [await post(place, "/api/sign-in", undefined, { name: "x", password: TEST_PASSWORD }, { "sec-fetch-site": "cross-site" }), 403, "Another site’s page can’t use this daemon"],
      [await post(place, `/api/sign-in/${crypto.randomUUID()}`, undefined, { secret: "s".repeat(40) }), 403, "Only the Shore page in a browser can use this endpoint, and this request has no Origin header"],
    ];
    for (const [answer, status, message] of answers) expect([answer.status, ((await answer.json()) as { message: string }).message]).toEqual([status, message]);
  });
});
