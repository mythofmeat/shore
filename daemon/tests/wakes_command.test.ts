import { expect, test } from "bun:test";

import { wakesView, type WakesContext } from "../src/commands/wakes.ts";
import { outcomeOf } from "./support/outcome.ts";

test("the Scheduled page says so when Shore can't look for the character's schedules just then", async () => {
  const ctx = { character: "ada", now: () => 0, triggers: { page: async () => await Promise.resolve(undefined) } } as unknown as WakesContext;
  expect(await outcomeOf(wakesView(ctx))).toThrow("Shore could not look for ada's schedules just now");
});
