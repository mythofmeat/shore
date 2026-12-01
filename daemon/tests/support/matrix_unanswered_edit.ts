import { editEvent, startBridge } from "./matrix.ts";

const ROOM = "!room:example.org";

const { bot, events, stop } = await startBridge({ bound: [[ROOM, "ada"]] });
events.record({ msgId: "m1", roomId: ROOM, eventId: "$e1", origin: "assistant", content: "reply" });
await bot.hear(editEvent(ROOM, "$e1", "better"));
await stop();
process.stdout.write("stopped\n");
