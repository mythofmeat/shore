import { renameSync } from "node:fs";

import { shoreLog } from "../../log.ts";
import { readDocument, writeDocument } from "../../storage/documents.ts";

export interface Sidecar<T> {
  read(): T;
  write(value: T): void;
}

function quarantine(path: string, reason: string): void {
  const aside = `${path}.corrupt.${new Date().toISOString().replace(/[:.]/g, "-")}`;
  try {
    renameSync(path, aside);
    shoreLog.warn(`shore: ${path} was unreadable (${reason}); set aside as ${aside}`);
  } catch (e) {
    shoreLog.warn(`shore: could not set ${path} aside: ${String(e)}`);
  }
}

export function jsonSidecar<T>(path: string | undefined, fallback: () => T): Sidecar<T> {
  if (path === undefined) {
    let held = fallback();
    return {
      read: () => held,
      write: (value) => {
        held = value;
      },
    };
  }

  return {
    read: () => {
      let raw: string;
      try {
        const stored = readDocument(path);
        if (stored === undefined) return fallback();
        raw = stored;
      } catch (e) {
        quarantine(path, String(e));
        return fallback();
      }
      try {
        return JSON.parse(raw) as T;
      } catch (e) {
        quarantine(path, String(e));
        return fallback();
      }
    },
    write: (value) => {
      writeDocument(path, JSON.stringify(value));
    },
  };
}
