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

test("a section that needs a restart has changed when a setting in a table inside it, a duration or a setting that was unset changes, and not when its default is written out another way", () => {
  const configured = (table: Record<string, unknown>) => parseConfigTable(table, DIRS, () => {});
  const changes = (before: Record<string, unknown>, after: Record<string, unknown>) => restartRequiredChanges(configured(before), configured(after));
  expect([
    changes({ daemon: { web: { bind_addr: "127.0.0.1:1" } } }, { daemon: { web: { bind_addr: "127.0.0.1:2" } } }),
    changes({ daemon: { shutdown_grace: "29m" } }, { daemon: { shutdown_grace: "30m" } }),
    changes({}, { daemon: { web: { public_origin: "https://shore.example" } } }),
    changes({ notifications: { token_env: "NTFY_TOKEN" } }, {}),
    changes({ daemon: { shutdown_grace: "1740s" } }, {}),
  ]).toEqual([["[daemon]"], ["[daemon]"], ["[daemon]"], ["[notifications]"], []]);
});
