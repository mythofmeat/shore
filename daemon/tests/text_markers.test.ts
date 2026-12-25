import { afterAll, afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { readProjects, withNewProject, writeProjects } from "../src/engine/projects.ts";
import type { Message } from "../src/engine/types.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import { sizedImage } from "./support/sized_image.ts";
import { restoreTestEnv } from "./support/env.ts";
import { required } from "../src/util/required.ts";
import { Texts } from "../src/texts/texts.ts";
import { parameterText, TEXT_SPECS, TEXTS, toolText, type TextSpec } from "../src/texts/registry.ts";
import { seenWordings } from "../src/texts/seen.ts";
import { writeDocument } from "../src/storage/documents.ts";
import { ALL_TOOLS } from "../src/tools/registry.ts";
import { MINUTE, SOUL_READ, T0, at, withCharacter } from "./support/character_world.ts";
import { shellCall } from "./support/self.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

const MARKED = TEXTS;

function declared(spec: TextSpec): string[] {
  return Object.keys(spec.values).filter((value) => value !== "<tool>");
}

function marker(spec: TextSpec): string {
  return `⟦${spec.name}${declared(spec).map((value) => `{{#if ${value}}}|${value}={{${value}}}{{/if}}`).join("")}⟧`;
}

function leftOver(text: string, theirs: readonly string[]): string {
  let left = text;
  for (let before = ""; before !== left;) {
    before = left;
    left = left.replace(/⟦[^⟦⟧]*⟧/g, "");
  }
  for (const words of theirs) left = left.split(words).join("");
  return left.trim();
}

function requestTexts(request: SidecarRequest): string[] {
  const inner = (content: unknown): string[] => typeof content === "string" ? [content]
    : Array.isArray(content) ? content.flatMap((block: { type: string; text?: string }) => block.type === "text" ? [block.text ?? ""] : []) : [];
  const described = (schema: unknown): string[] => {
    if (typeof schema !== "object" || schema === null) return [];
    return Object.entries(schema).flatMap(([key, value]) => key === "description" && typeof value === "string" ? [value] : described(value));
  };
  return [
    ...(request.system ?? []).map((block) => block.text),
    ...request.messages.flatMap((message) => message.content.flatMap((block) => block.type === "text" ? [block.text] : block.type === "tool_result" ? inner(block.content) : [])),
    ...(request.tools ?? []).flatMap((tool) => [tool.description, ...described(tool.input_schema)]),
  ];
}

test("with every text Shore writes pointed at a marker, replies and a reminder's wake hold nothing of Shore's but the markers, and each text is given the values the list names", async () => {
  const watching = spyOn(Texts.prototype, "render");
  const rendered: Parameters<Texts["render"]>[] = [];
  const enabled = ALL_TOOLS.map((tool) => tool.name);
  try {
    await withCharacter(async ({ runtime, script, data, workspace, say, thread, ring }) => {
      const config = join(dirname(data), "config");
      await mkdir(join(config, "texts"), { recursive: true });
      for (const spec of MARKED) await writeFile(join(config, "texts", `${spec.name}.md`), `${marker(spec)}\n`);
      await writeFile(join(workspace, "notes.md"), "The fox is called Rue.");
      await writeFile(join(workspace, "lamp.png"), await sizedImage(8, 8));
      writeProjects(data, "ada", withNewProject(readProjects(data, "ada"), { name: "Ring", instructions: "A story in parts", files: ["notes.md", "!cat notes.md"], by: "user" }, new Date(T0).toISOString()).index);
      await runtime.registry.createThread("ada", "ring", { label: "The ring", project: "ring" });
      const engine = await runtime.registry.getOrCreate("ada", "main");
      const message = (id: string, role: Message["role"], text: string, minutes: number, extra: Partial<Message> = {}): Message => ({
        msg_id: id, role, content: text, images: [], content_blocks: text === "" ? [] : [{ type: "text", text }], alternatives: [], timestamp: new Date(T0 + minutes * MINUTE).toISOString(), ...extra,
      });
      for (const each of [
        message("a0", "assistant", "I was waiting for you.", 0),
        message("u1", "user", "here is the lamp", 1, { images: [{ path: join(workspace, "lamp.png") }, { path: join(workspace, "gone.png") }] }),
        message("a1", "assistant", "It glows: ![[nowhere.png]]", 2, { images: [{ path: "", embed: "![[nowhere.png]]", problem: "no picture matches" }, { path: join(workspace, "drawn.png"), caption: "a drawing" }] }),
        message("w1", "assistant", "I lit it while you were away.", 50, { origin: "autonomous" }),
        message("u2", "user", "thank you", 120, { last_elsewhere: { thread: "garden", at: new Date(T0 + 100 * MINUTE).toISOString() } }),
        message("a2", "assistant", "You're welcome.", 121),
      ]) await engine.appendMessage(each);
      at(124);
      await say("tell me a story in parts", "ring");
      script.replyTool = shellCall("reminder", "add", "in 10m", "--every", "1h", "--project", "Ring", "--check", "cat notes.md", "Trim the lamp");
      await say("go on");
      script.again = 1;
      script.aside = "Let me look.";
      await ring(140);
      await runtime.historyIndex.bringUpToDate("ada", 60_000);

      const theirs = [
        "here is the lamp", "thank you", "tell me a story in parts", "go on",
        "I was waiting for you.", "It glows: ![[nowhere.png]]", "I lit it while you were away.", "You're welcome.",
        "reply to: tell me a story in parts", "reply to: go on", "reply to: thank you",
        "Let me look.", "Done.", "1\tAda", SOUL_READ, "Ada", "The fox is called Rue.", "A story in parts", "Trim the lamp",
        "cat notes.md", "in 10m", "1h", "Ring", "The ring",
      ].sort((a, b) => b.length - a.length);
      const woken = runtime.registry.listThreads("ada").find((record) => record.wake !== undefined);
      expect(woken?.project).toBe("ring");
      const requests = [...script.replies, ...script.wakes];
      expect(script.wakes.length).toBeGreaterThanOrEqual(2);
      expect(requests.flatMap((request) => requestTexts(request).filter((text) => leftOver(text, theirs) !== ""))).toEqual([]);
      const wake = await thread(woken?.id ?? "");
      expect(wake.flatMap((each) => each.role === "user" && each.origin === "autonomous" ? [leftOver(each.content, theirs)] : [])).toEqual([""]);
    }, (app) => {
      app.tools.enabled = enabled;
      app.chat.user_timestamps = "always";
      app.texts = Object.fromEntries(MARKED.map((spec) => [spec.name, `texts/${spec.name}.md`]));
    });
  } finally {
    rendered.push(...watching.mock.calls);
    watching.mockRestore();
  }
  const given = new Map<string, Set<string>[]>();
  for (const [name, values = {}] of rendered) given.set(name, [...given.get(name) ?? [], new Set(Object.keys(values))]);

  const toolTexts = ALL_TOOLS.flatMap((tool) => [toolText(tool.name), ...Object.keys((tool.parameters as { properties: Record<string, unknown> }).properties).map((parameter) => parameterText(tool.name, parameter))]);
  expect([...given.keys()].filter((name) => !toolTexts.includes(name)).sort()).toEqual([
    "reminder_wake", "embed_not_sent", "length", "opened_by_you", "output_bash", "output_cut", "current_thread", "pinned_threads", "recent_threads", "project_list", "reminders", "reminder_row", "project_row", "thread_row",
    "picture", "picture_gone", "picture_send_problem", "pictures_not_sent", "pinned_command", "pinned_file", "project", "read_end", "read_line_cut", "read_lines",
    "self_reminder_set", "sent_picture", "shell", "thread_title", "time", "time_later", "wake_turn", "weekday",
].sort());
  expect(toolTexts.filter((name) => !given.has(name))).toEqual([]);
  const mismatched = [...given].flatMap(([name, calls]) => {
    const spec = required(TEXT_SPECS.get(name));
    return calls.flatMap((keys) => {
      const extra = [...keys].filter((key) => !declared(spec).includes(key) && !(name.startsWith("tool_") && enabled.includes(key)));
      const missing = declared(spec).filter((key) => !keys.has(key));
      return extra.length === 0 && missing.length === 0 ? [] : [`${name}: given ${extra.join(", ") || "nothing extra"}, not given ${missing.join(", ") || "nothing"}`];
    });
  });
  expect([...new Set(mismatched)]).toEqual([]);
});

test("a runtime keeps the wording it first runs with, the list shows Shore's texts an update reworded until they are marked seen, and marking them seen answers with the list as it is now", async () => {
  await withCharacter(async ({ data, command }) => {
    expect(seenWordings(data)).toEqual(Object.fromEntries(TEXTS.map((spec) => [spec.name, spec.shipped])));
    writeDocument(join(data, "texts_seen.json"), JSON.stringify({ ...seenWordings(data), reminder_wake: "Wake up." }));
    const listed = async (name: string) => (await command(name, {}) as unknown as { data: { texts: { name: string; changed: boolean; previous: string | null }[] } }).data.texts;
    expect((await listed("texts")).filter((text) => text.changed).map((text) => [text.name, text.previous])).toEqual([["reminder_wake", "Wake up."]]);
    expect((await listed("texts_seen")).filter((text) => text.changed)).toEqual([]);
    expect((await listed("texts")).filter((text) => text.changed)).toEqual([]);
    expect(seenWordings(data)?.["reminder_wake"]).toBe(required(TEXT_SPECS.get("reminder_wake")).shipped);
  });
});
