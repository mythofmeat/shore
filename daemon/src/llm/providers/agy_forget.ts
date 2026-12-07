import { shoreLog } from "../../log.ts";
import { describeError } from "../errors.ts";
import { sharedAgyConnection, type AgyConnection } from "./agy_connection.ts";
import { readAgyBook, writeAgyBook } from "./agy_sessions.ts";

export type AgyForget = (mine: (key: string) => boolean) => number;

export function forgetAgySessions(mine: (key: string) => boolean, connection: Pick<AgyConnection, "paths" | "end"> = sharedAgyConnection()): number {
  try {
    const path = connection.paths.sessions;
    const book = readAgyBook(path);
    const gone = Object.entries(book).filter(([key]) => mine(key));
    if (gone.length === 0) return 0;
    writeAgyBook(path, Object.fromEntries(Object.entries(book).filter(([key]) => !mine(key))));
    for (const [, thread] of gone) connection.end(thread.sessionId);
    return gone.length;
  } catch (error) {
    shoreLog.warn(`agy: could not forget the sessions agy holds for a thread, so they stay until agy removes them as unused: ${describeError(error)}`);
    return 0;
  }
}
