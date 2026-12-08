import { shoreLog } from "../../log.ts";
import { describeError } from "../errors.ts";
import { sharedAgyConnection, type AgyConnection } from "./agy_connection.ts";
import { readAgyStore, writeAgyStore } from "./agy_sessions.ts";

export type AgyForget = (mine: (key: string) => boolean) => number;

export function forgetAgySessions(mine: (key: string) => boolean, connection: Pick<AgyConnection, "paths" | "end"> = sharedAgyConnection()): number {
  try {
    const path = connection.paths.sessions;
    const { threads, snapshots } = readAgyStore(path);
    const gone = Object.entries(threads).filter(([key]) => mine(key));
    const kept = Object.entries(snapshots).filter(([key]) => mine(key));
    if (gone.length + kept.length === 0) return 0;
    writeAgyStore(path, {
      threads: Object.fromEntries(Object.entries(threads).filter(([key]) => !mine(key))),
      snapshots: Object.fromEntries(Object.entries(snapshots).filter(([key]) => !mine(key))),
    });
    const ended = [...gone.map(([, thread]) => thread), ...kept.flatMap(([, copies]) => copies)];
    for (const session of ended) connection.end(session.sessionId);
    return ended.length;
  } catch (error) {
    shoreLog.warn(`agy: could not forget the sessions agy holds for a thread, so they stay until agy removes them as unused: ${describeError(error)}`);
    return 0;
  }
}
