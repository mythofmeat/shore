import { expect, test } from "bun:test";

import { parseConfigTable } from "../src/config/loader.ts";
import { restartRequiredChanges } from "../src/config/restart.ts";

const DIRS = { config: "/nowhere/config", data: "/nowhere/data", cache: "/nowhere/cache", runtime: "/nowhere/runtime" };
const notifying = (notifications: Record<string, unknown>) => parseConfigTable({ notifications }, DIRS, () => {});

test("a list in a section that needs a restart has changed when an item changes, is added or goes, or when it is set where it wasn't", () => {
  const changes = (before: Record<string, unknown>, after: Record<string, unknown>) => restartRequiredChanges(notifying(before), notifying(after));
  expect([
    changes({ events: ["error"] }, { events: ["usage_warning"] }),
    changes({ events: ["error"] }, { events: ["error", "usage_warning"] }),
    changes({ events: ["error", "usage_warning"] }, { events: ["error"] }),
    changes({}, { via: "command", command: ["notify"] }),
    changes({ events: ["error", "usage_warning"] }, { events: ["error", "usage_warning"] }),
  ]).toEqual([["[notifications]"], ["[notifications]"], ["[notifications]"], ["[notifications]"], []]);
});
