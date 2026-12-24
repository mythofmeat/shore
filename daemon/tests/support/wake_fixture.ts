import { changeProjects, withNewProject } from "../../src/engine/projects.ts";
import { changeReminders, withNewReminder } from "../../src/engine/reminders.ts";
import { MessageStore } from "../../src/engine/message_store.ts";
import { archiveThread, createThread, noticeThread, setThreadHidden, type NewThread } from "../../src/engine/threads.ts";
import type { ShoreRuntime } from "../../src/runtime.ts";
import { conversationOf } from "../../src/storage/conversations.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const BEDS = "Check the soil sensor in the raised beds and write what it says in notes/beds.md. If it has dropped below thirty percent, work out which bed needs water first and tell me before the sun is on them; otherwise there is no need to write.";

export async function seedWakes(runtime: ShoreRuntime, character: string): Promise<void> {
  const { data } = runtime.registry.globalConfig().dirs;
  const now = Date.now();
  const ago = (ms: number) => new Date(now - ms).toISOString();
  for (const name of ["Garden", "Pond"]) await changeProjects(data, character, (index) => ({ index: withNewProject(index, { name, by: "user" }, ago(90 * DAY)).index, value: undefined }));
  const made = async (id: string, ms: number, options: NewThread, turns = 1) => {
    await createThread(data, character, id, ago(ms), options);
    const store = await MessageStore.load(conversationOf(data, character, id));
    for (let turn = 0; turn < turns; turn++) {
      for (const role of ["user", "assistant"] as const) {
        const text = `${role === "user" ? "Asked" : "Answered"} ${String(turn + 1)}`;
        await store.append({ msg_id: `${id}-${role}-${String(turn)}`, role, content: text, images: [], content_blocks: [{ type: "text", text }], timestamp: ago(ms) });
      }
    }
  };
  await made("beans", 2 * HOUR, { label: "Broad beans", project: "garden" }, 12);
  await made("compost", 3 * DAY, { label: "The compost heap", project: "garden" }, 4);
  await made("slugs", 9 * DAY, { label: "Slugs", project: "garden" }, 2);
  await made("seeds", 40 * DAY, { label: "Seed order", project: "garden" }, 1);
  await setThreadHidden(data, character, "seeds", true, ago(30 * DAY));
  const wake = (reminder: number, ms: number, note: string, every?: string) => ({ reminder, note, at: ago(ms), set: ago(60 * DAY), ...(every === undefined ? {} : { every }) });
  for (let day = 0; day < 33; day++) await made(`beds-${String(day)}`, day * DAY + HOUR, { auto_label: true, created_by: "character", project: "garden", wake: wake(1, day * DAY + HOUR, BEDS, "1d"), ...(day % 4 === 1 ? { label: "Beds are damp enough" } : {}) }, 0);
  for (let week = 0; week < 2; week++) await made(`frogs-${String(week)}`, week * 7 * DAY + 5 * HOUR, { auto_label: true, created_by: "character", wake: wake(2, week * 7 * DAY + 5 * HOUR, "Listen for frogs.", "1w") }, 0);
  for (const [id, label, ms] of [["dry", "Bed three is dry", 30 * HOUR], ["frost", "Frost tonight", 8 * DAY]] as const) {
    await made(id, ms, { label, created_by: "character", project: "garden", wake: wake(1, ms, BEDS, "1d") });
    await noticeThread(data, character, id, ago(ms));
  }
  await archiveThread(data, character, "frost", { now: () => ago(7 * DAY) });
  for (const [project, every, note] of [["garden", { count: 1, unit: "d" }, BEDS], [undefined, { count: 1, unit: "w" }, "Listen for frogs."]] as const) {
    await changeReminders(data, character, (index) => ({ index: withNewReminder(index, { at: now + DAY, every, note, by: "character", ...(project === undefined ? {} : { project }) }, now - 60 * DAY).index, value: undefined }));
  }
}
